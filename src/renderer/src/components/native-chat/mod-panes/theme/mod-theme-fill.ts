import { isPlainRecord } from '#shared/validation/plain-record'
import type { Rgba } from '#shared/color/rgba-contrast'
import { finite } from '#shared/agent-session/mod-panes/tree/mod-pane-tree-props'
import { modThemeCss, readModThemeColor } from './mod-theme-color'
import type { ModThemePalette } from './mod-theme-palette'

/** A still ground or a style rule's fill, as CSS, with every color words may sit on. */
export type ModThemeFill = {
  image: string
  size: string
  repeat: string
  colors: Rgba[]
  /** A drawing cut in nine, which frames its box as a `border-image`. */
  slice: { insets: [number, number, number, number]; tiles: boolean } | null
}

function readSize(value: unknown): [number, number] | null {
  const [width, height] = Array.isArray(value) ? value : [value, value]
  const w = finite(width, 1, 256)
  const h = finite(height, 1, 256)
  return w === null || h === null ? null : [w, h]
}

function tiling(source: Record<string, unknown>): { size: string; repeat: string } {
  const size = readSize(source.size)
  return {
    size: size && source.size !== undefined ? `${size[0]}px ${size[1]}px` : '100% 100%',
    repeat: source.repeat === true ? 'repeat' : 'no-repeat'
  }
}

function readGradient(
  gradient: Record<string, unknown>,
  palette: ModThemePalette
): ModThemeFill | null {
  const { stops } = gradient
  if (!Array.isArray(stops) || stops.length < 2 || stops.length > 16) {
    return null
  }
  const read = stops.flatMap((stop: unknown, index) => {
    const color = readModThemeColor(isPlainRecord(stop) ? stop.color : stop, palette)
    const at = isPlainRecord(stop) ? finite(stop.at, 0, 1) : index / (stops.length - 1)
    return color && at !== null ? [{ color, at }] : []
  })
  if (read.length !== stops.length) {
    return null
  }
  const list = read.map(({ color, at }) => `${modThemeCss(color)} ${at * 100}%`).join(', ')
  const angle = finite(gradient.angle, -360, 360) ?? 180
  return {
    image:
      gradient.shape === 'radial'
        ? `radial-gradient(ellipse farthest-side, ${list})`
        : `linear-gradient(${angle}deg, ${list})`,
    ...tiling(gradient),
    colors: read.map(({ color }) => color),
    slice: null
  }
}

const MAX_PATH_CHARS = 16_384
const PATH_DATA = /^[\sMmLlHhVvCcSsQqTtAaZz\d.,eE+-]*$/

function readVector(
  vector: Record<string, unknown>,
  palette: ModThemePalette
): ModThemeFill | null {
  const box = readSize(vector.viewBox)
  const { paths } = vector
  if (box === null || !Array.isArray(paths) || paths.length === 0 || paths.length > 64) {
    return null
  }
  const colors: Rgba[] = []
  const drawn = paths.flatMap((path: unknown) => {
    const d = isPlainRecord(path) ? path.d : path
    const own = isPlainRecord(path) ? path : {}
    const color = readModThemeColor(own.color ?? vector.color, palette)
    if (typeof d !== 'string' || d.length > MAX_PATH_CHARS || !PATH_DATA.test(d) || !color) {
      return []
    }
    colors.push(color)
    const stroke = finite(own.strokeWidth, 0.1, 64)
    const paint =
      stroke === null
        ? `fill="${modThemeCss(color)}" fill-rule="evenodd"`
        : `fill="none" stroke="${modThemeCss(color)}" stroke-width="${stroke}" vector-effect="non-scaling-stroke"`
    return [`<path d="${d}" ${paint}/>`]
  })
  if (drawn.length === 0) {
    return null
  }
  const [width, height] = readSize(vector.size) ?? box
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${box[0]} ${box[1]}" preserveAspectRatio="none">${drawn.join('')}</svg>`
  const given = Array.isArray(vector.slice) ? vector.slice : Array(4).fill(vector.slice)
  const insets = given.map((inset) => finite(inset, 0, 48))
  const [top, right, bottom, left] = insets
  const sliced = top != null && right != null && bottom != null && left != null
  const tiles = vector.repeat === true
  return {
    image: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`,
    size: tiles ? `${width}px ${height}px` : '100% 100%',
    repeat: tiles ? 'repeat' : 'no-repeat',
    colors,
    slice: sliced ? { insets: [top, right, bottom, left], tiles } : null
  }
}

export function readModThemeFill(value: unknown, palette: ModThemePalette): ModThemeFill | null {
  if (!isPlainRecord(value)) {
    return null
  }
  if (isPlainRecord(value.gradient)) {
    return readGradient(value.gradient, palette)
  }
  return isPlainRecord(value.vector) ? readVector(value.vector, palette) : null
}
