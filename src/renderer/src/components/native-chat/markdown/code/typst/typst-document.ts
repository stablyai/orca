import type { TypstChatColors } from './typst-chat-colors'

/** `textPx`: the size of the text around the block. */
export type TypstLook = { colors: TypstChatColors; widthPx: number; textPx: number }
export type TypstDrawing = { src: string; width: number; height: number }

const PX_PER_PT = 4 / 3
const MAX_SOURCE_CHARS = 100_000
// Scripts the bundled fonts lack, which would draw as empty boxes.
const UNDRAWN_SCRIPT =
  /[\u0590-\u1cff\u2e80-\u9fff\ua000-\ud7ff\uf900-\ufdff\ufe70-\ufeff\u{1f000}-\u{3ffff}]/u

const PALETTES = {
  dark: {
    fg: '#ededed',
    muted: '#a1a1a1',
    link: '#6cb6ff',
    border: '#4a4a4a',
    bg: '#171717',
    'code-bg': '#262626',
    red: '#ff7b72',
    green: '#5fd38d',
    blue: '#6cb6ff',
    yellow: '#e3c04f',
    orange: '#f0a35e',
    purple: '#c9a2ff'
  },
  light: {
    fg: '#1f1f1f',
    muted: '#6b6b6b',
    link: '#0b63c5',
    border: '#c9c9c9',
    bg: '#ffffff',
    'code-bg': '#f4f4f4',
    red: '#c62f2f',
    green: '#1a7f45',
    blue: '#0b63c5',
    yellow: '#94700a',
    orange: '#b4540a',
    purple: '#7a3fc4'
  }
}

/** Why a block is not worth handing to the compiler. */
export function typstRefusal(source: string): string | null {
  if (source.length > MAX_SOURCE_CHARS) {
    return `it is longer than ${MAX_SOURCE_CHARS.toLocaleString('en')} characters`
  }
  return UNDRAWN_SCRIPT.test(source) ? 'it uses characters its fonts do not have' : null
}

/** The chat's own page, text and colors, which the block may override. `theme` is the dictionary
 *  the Intelligent UI mod gives its blocks, so a reply written for it draws here too. */
export function typstDocument(source: string, { colors, widthPx, textPx }: TypstLook): string {
  const { dark } = colors
  const palette = { ...PALETTES[dark ? 'dark' : 'light'], ...colors.inks }
  const width = `${widthPx / PX_PER_PT}pt`
  const textSize = `${textPx / PX_PER_PT}pt`
  const entries = Object.entries(palette).map(([name, hex]) => `${name}: rgb("${hex}")`)
  const series = (['blue', 'orange', 'green', 'red', 'purple', 'yellow'] as const).map(
    (name) => `rgb("${palette[name]}")`
  )
  return [
    `#let theme = (dark: ${dark}, ${entries.join(', ')}, accent: rgb("${palette.link}"), palette: (${series.join(', ')}), width: ${width}, page-width: ${width}, height: ${widthPx * 0.5}pt, text-size: ${textSize}, sans: ("Geist",), mono: ("DejaVu Sans Mono",))`,
    `#set page(width: ${width}, height: auto, margin: 1pt, fill: none)`,
    `#set text(font: "Geist", size: ${textSize}, fill: theme.fg)`,
    '#set table(stroke: 0.5pt + theme.border)',
    '#show math.equation: set text(font: "New Computer Modern Math")',
    '#show raw: set text(font: "DejaVu Sans Mono")',
    source
  ].join('\n')
}

/** Shapes left at Typst's default black stroke take the text's color, or a dark chat hides them.
 *  Shown as an `<img>`, where an SVG runs nothing and loads nothing. */
export function typstDrawing(
  svg: string,
  size: { width: number; height: number },
  { dark, inks }: TypstChatColors
): TypstDrawing {
  const visible = dark
    ? svg.replaceAll(/stroke="#000(?:000)?"/g, `stroke="${inks?.fg ?? PALETTES.dark.fg}"`)
    : svg
  return {
    src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(visible)}`,
    width: size.width * PX_PER_PT,
    height: size.height * PX_PER_PT
  }
}
