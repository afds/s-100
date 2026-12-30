// Feature geometry in lon/lat from the dataset's spatial records.
import { RCNM, type Mask, type S101Dataset, type SpatialRef } from './s101.ts'

export type Coord = [number, number]

export type Geom =
  | { type: 'Point'; coord: Coord }
  | { type: 'MultiPoint'; coords: Coord[]; z: number[] }
  | { type: 'LineString'; lines: Coord[][] }
  | { type: 'Polygon'; rings: Coord[][] }

function curveCoords(ds: S101Dataset, rrid: number): Coord[] {
  const c = ds.curves.get(rrid)
  if (!c) return []
  // A curve's own coordinates already start and end on its boundary points (PTAS).
  const out: Coord[] = []
  for (let i = 0; i < c.coords.length; i += 2) out.push([c.coords[i], c.coords[i + 1]])
  return out
}

export function lineCoords(
  ds: S101Dataset,
  ref: { rrnm: number; rrid: number; ornt: number }
): Coord[] {
  let coords: Coord[]
  if (ref.rrnm === RCNM.curve) coords = curveCoords(ds, ref.rrid)
  else if (ref.rrnm === RCNM.composite) {
    coords = []
    for (const r of ds.composites.get(ref.rrid)?.refs ?? []) {
      const part = lineCoords(ds, r)
      if (coords.length && part.length) part.shift()
      coords.push(...part)
    }
  } else coords = []
  return ref.ornt === 2 ? coords.slice().reverse() : coords
}

/**
 * The lines and boundaries of `refs` without their masked curves. What is left
 * of a ring or composite curve stays joined up to the next masked curve.
 */
export function unmaskedLines(ds: S101Dataset, refs: SpatialRef[], masks: Mask[]): Coord[][] {
  const key = (r: { rrnm: number; rrid: number }) => `${r.rrnm}|${r.rrid}`
  // Converted S-57 data can hold 255, there "masking is not relevant".
  const masked = new Set(masks.filter((m) => m.mind === 1 || m.mind === 2).map(key))
  const lines: Coord[][] = []
  let line: Coord[] | undefined
  const add = (ref: SpatialRef, reversed: boolean) => {
    if (masked.has(key(ref))) {
      line = undefined
      return
    }
    const backward = reversed !== (ref.ornt === 2)
    if (ref.rrnm === RCNM.composite) {
      const parts = ds.composites.get(ref.rrid)?.refs ?? []
      for (const part of backward ? parts.slice().reverse() : parts) add(part, backward)
      return
    }
    const coords = lineCoords(ds, { ...ref, ornt: backward ? 2 : 1 })
    if (!coords.length) return
    if (line) line.push(...coords.slice(1))
    else lines.push((line = coords))
  }
  const paths = refs.flatMap((r) =>
    r.rrnm === RCNM.surface ? (ds.surfaces.get(r.rrid)?.refs ?? []) : [r]
  )
  for (const path of paths) {
    line = undefined
    add(path, false)
  }
  return lines
}

const KIND_RCNM: Record<string, number> = {
  Point: RCNM.point,
  MultiPoint: RCNM.multipoint,
  Curve: RCNM.curve,
  CompositeCurve: RCNM.composite,
  Surface: RCNM.surface
}

export function parseSpatialId(id: string): { rrnm: number; rrid: number } {
  const [kind, rrid] = id.split('|')
  return { rrnm: KIND_RCNM[kind] ?? 0, rrid: Number(rrid) }
}

export function spatialGeom(ds: S101Dataset, ref: SpatialRef): Geom | undefined {
  switch (ref.rrnm) {
    case RCNM.point: {
      const p = ds.points.get(ref.rrid)
      return p ? { type: 'Point', coord: [p.x, p.y] } : undefined
    }
    case RCNM.multipoint: {
      const m = ds.multipoints.get(ref.rrid)
      if (!m) return undefined
      const coords: Coord[] = []
      const z: number[] = []
      for (let i = 0; i < m.pts.length; i += 3) {
        coords.push([m.pts[i], m.pts[i + 1]])
        z.push(m.pts[i + 2])
      }
      return { type: 'MultiPoint', coords, z }
    }
    case RCNM.curve:
    case RCNM.composite:
      return { type: 'LineString', lines: [lineCoords(ds, ref)] }
    case RCNM.surface: {
      const s = ds.surfaces.get(ref.rrid)
      if (!s) return undefined
      const outer = s.refs.filter((r) => r.usag === 1).map((r) => lineCoords(ds, r))
      const inner = s.refs.filter((r) => r.usag !== 1).map((r) => lineCoords(ds, r))
      return { type: 'Polygon', rings: [...outer, ...inner] }
    }
  }
  return undefined
}

export function featureGeom(ds: S101Dataset, spas: SpatialRef[]): Geom | undefined {
  if (!spas.length) return undefined
  if (spas.length === 1) return spatialGeom(ds, spas[0])
  const geoms = spas.map((r) => spatialGeom(ds, r)).filter((g): g is Geom => !!g)
  if (geoms.every((g) => g.type === 'LineString'))
    return {
      type: 'LineString',
      lines: geoms.flatMap((g) => g.lines)
    }
  return geoms[0]
}
