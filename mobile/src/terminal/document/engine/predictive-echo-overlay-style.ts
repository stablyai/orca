import type { PredictiveEchoStyle } from '../../../../../src/shared/terminal/predictive-echo/contracts'
import type { TerminalDocumentTerminal } from '../document-terminal-shape'
import { unzoomedBoxPx } from '../terminal-text-unzoom'

const ANSI_KEYS =
  'black,red,green,yellow,blue,magenta,cyan,white,brightBlack,brightRed,brightGreen,brightYellow,brightBlue,brightMagenta,brightCyan,brightWhite'.split(
    ','
  )

export function parseRgb(color: string | undefined): [number, number, number] | null {
  const raw = color ? color.trim() : ''
  const hex = /^#([0-9a-f]{6}|[0-9a-f]{3})(?:[0-9a-f]{1,2})?$/i.exec(raw)
  if (hex) {
    const h = hex[1]
    const n = (i: number) =>
      h.length === 6
        ? Number.parseInt(h.slice(i * 2, i * 2 + 2), 16)
        : Number.parseInt(h[i], 16) * 17
    return [n(0), n(1), n(2)]
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(raw)
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null
}

export function resolveOpaqueBg(bg: string | undefined): string {
  const rgb = parseRgb(bg)
  if (rgb) {
    return `rgb(${Math.round(rgb[0])},${Math.round(rgb[1])},${Math.round(rgb[2])})`
  }
  const t = bg ? bg.trim() : ''
  return t && t.toLowerCase() !== 'transparent' ? t : '#000000'
}

export type OverlayThemeColors = {
  fg: string
  bg: string
  cursorColor: string
  cursorAccent: string
}

export function resolveOverlayThemeColors(term: TerminalDocumentTerminal): OverlayThemeColors {
  const live = term._core?._themeService?.colors
  const theme = term.options.theme
  const fg = live?.foreground?.css || theme?.foreground || '#ffffff'
  const bg = resolveOpaqueBg(live?.background?.css || theme?.background)
  // A TUI that hides the cursor draws its own caret in inverse video.
  if (term.modes?.showCursor === false) {
    return { fg, bg, cursorColor: fg, cursorAccent: bg }
  }
  return {
    fg,
    bg,
    cursorColor: live?.cursor?.css || theme?.cursor || fg,
    cursorAccent: live?.cursorAccent?.css || theme?.cursorAccent || bg
  }
}

// Chrome 74 / iOS 15.1 safe dimming without CSS `color-mix()` or element opacity bleed.
export function resolveStyledFg(fg: string, bg: string, style: PredictiveEchoStyle): string {
  const w = style === 'dim' ? 0.55 : style === 'underline' ? 0.92 : 1
  const f = w < 1 ? parseRgb(fg) : null
  const b = f ? parseRgb(bg) : null
  if (!f || !b) {
    return fg
  }
  const m = (i: number) => Math.round(f[i] * w + b[i] * (1 - w))
  return `rgb(${m(0)},${m(1)},${m(2)})`
}

export function resolveAnsiColor(
  isRgb: boolean,
  isPalette: boolean,
  code: number,
  liveAnsi: readonly ({ css?: string } | undefined)[] | undefined,
  theme: Record<string, string> | undefined,
  fallback: string
): string {
  if (isRgb) {
    return `rgb(${(code >> 16) & 255},${(code >> 8) & 255},${code & 255})`
  }
  if (!isPalette || code < 0 || code > 255) {
    return fallback
  }
  if (liveAnsi?.[code]?.css) {
    return liveAnsi[code].css
  }
  if (code < 16) {
    return theme?.[ANSI_KEYS[code]] || fallback
  }
  if (code < 232) {
    const n = code - 16
    const ch = (v: number) => (v === 0 ? 0 : 55 + v * 40)
    return `rgb(${ch(Math.floor(n / 36))},${ch(Math.floor((n % 36) / 6))},${ch(n % 6)})`
  }
  const g = 8 + (code - 232) * 10
  return `rgb(${g},${g},${g})`
}

export function paintBox(
  el: HTMLSpanElement,
  text: string,
  rect: [number, number, number, number],
  bg: string,
  color: string,
  extraCss = ''
): void {
  el.textContent = text
  el.style.cssText = `position:absolute;top:0;left:0;white-space:pre;overflow:hidden;box-sizing:border-box;display:block;width:${unzoomedBoxPx(rect[2] + 0.75)};height:${unzoomedBoxPx(rect[3])};transform:translate3d(${unzoomedBoxPx(rect[0])},${unzoomedBoxPx(rect[1])},0);background:${bg};box-shadow:${unzoomedBoxPx(-0.75)} 0 0 0 ${bg};color:${color};text-decoration:none${extraCss}`
}
