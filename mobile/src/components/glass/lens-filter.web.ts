// The bend at a lens's edge, as an SVG filter over the lens's own content. WebKit paints nothing for
// userSpaceOnUse regions or a sized feImage, so the filter fills the element's box and so does the map.

/** Content drawn past the lens on every side, for the bend to pull in. */
export const LENS_BLEED = 14
/** How far in from the rim the bend reaches; an item's icon and name stand clear of it. */
export const LENS_EDGE = 13
const SCALE = 46
/** Map pixels per point; coarser, the rim's curve shows steps. */
const MAP_DENSITY = 2
/** Each colour bends a little differently, which splits white at the rim. */
const DISPERSION = { r: 1.2, g: 1, b: 0.8 } as const
const SVG = 'http://www.w3.org/2000/svg'

const made = new Map<string, string>()

function bendMap(width: number, height: number): string {
  const canvas = document.createElement('canvas')
  const w = Math.round((width + 2 * LENS_BLEED) * MAP_DENSITY)
  const h = Math.round((height + 2 * LENS_BLEED) * MAP_DENSITY)
  canvas.width = w
  canvas.height = h
  // Kept in memory: read back from the graphics chip, it held the page still under the first touch.
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) {
    return ''
  }
  const image = context.createImageData(w, h)
  const radius = Math.min(width, height) / 2
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const x = (i + 0.5) / MAP_DENSITY - LENS_BLEED
      const y = (j + 0.5) / MAP_DENSITY - LENS_BLEED
      const dx = x - Math.min(Math.max(x, radius), width - radius)
      const dy = y - height / 2
      const distance = Math.hypot(dx, dy) || 1
      const depth = radius - distance
      const inside = depth > 0 && depth < LENS_EDGE ? (1 - depth / LENS_EDGE) ** 2.4 : 0
      // The round ends fold content back on itself; the flat top and bottom leave it be.
      const end = Math.abs(dx / distance)
      const across = inside * (dx / distance)
      const down = inside * (dy / distance) * end * 0.15
      const at = (j * w + i) * 4
      image.data[at] = 128 - 127 * across
      image.data[at + 1] = 128 - 127 * down
      image.data[at + 2] = 128
      image.data[at + 3] = 255
    }
  }
  context.putImageData(image, 0, 0)
  return canvas.toDataURL()
}

/** The CSS `filter` for a lens this size, made once. */
export function lensFilter(width: number, height: number): string {
  const key = `${Math.round(width)}x${Math.round(height)}`
  const known = made.get(key)
  if (known) {
    return known
  }
  const id = `lens-${key}`
  const only = { r: '1 0 0 0 0', g: '0 1 0 0 0', b: '0 0 1 0 0' } as const
  const none = '0 0 0 0 0'
  const channel = (name: 'r' | 'g' | 'b') =>
    `<feDisplacementMap in="SourceGraphic" in2="map" scale="${SCALE * DISPERSION[name]}" xChannelSelector="R" yChannelSelector="G" result="bent-${name}"/>` +
    `<feColorMatrix in="bent-${name}" values="${(['r', 'g', 'b'] as const).map((row) => (row === name ? only[row] : none)).join(' ')} 0 0 0 1 0" result="${name}"/>`
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('width', '0')
  svg.setAttribute('height', '0')
  svg.setAttribute('aria-hidden', 'true')
  svg.style.position = 'absolute'
  svg.innerHTML =
    `<filter id="${id}" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">` +
    `<feImage href="${bendMap(width, height)}" preserveAspectRatio="none" result="map"/>` +
    `${channel('r')}${channel('g')}${channel('b')}` +
    `<feBlend in="r" in2="g" mode="screen" result="rg"/><feBlend in="rg" in2="b" mode="screen"/></filter>`
  document.body.append(svg)
  const filter = `url(#${id})`
  made.set(key, filter)
  return filter
}
