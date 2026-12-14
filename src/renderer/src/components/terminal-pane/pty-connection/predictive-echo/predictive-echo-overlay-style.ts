import type { Terminal } from '@xterm/xterm'
import type { PredictiveEchoStyle } from '../../../../../../shared/terminal/predictive-echo/contracts'

export type OverlayThemeColors = {
  fg: string
  bg: string
  cursorColor: string
  cursorAccent: string
}

export type TerminalWithInternalCore = Terminal & {
  readonly _core?: {
    coreService?: {
      decPrivateModes?: {
        cursorStyle?: 'block' | 'underline' | 'bar'
      }
    }
    _coreBrowserService?: {
      isFocused?: boolean
    }
    _themeService?: {
      colors?: {
        foreground?: { css?: string }
        background?: { css?: string }
        cursor?: { css?: string }
        cursorAccent?: { css?: string }
      }
    }
  }
}

/** Convert transparent/translucent theme backgrounds to an opaque cell mask so glyphs never double-draw. */
export function resolveOpaqueOverlayBackground(background: string | undefined): string {
  const raw = background?.trim()
  if (!raw || raw.toLowerCase() === 'transparent') {
    return '#000000'
  }
  const rgba = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/i.exec(raw)
  if (rgba) {
    return Number(rgba[4]) >= 0.99 ? raw : `rgb(${rgba[1]}, ${rgba[2]}, ${rgba[3]})`
  }
  const hex8 = /^#([0-9a-f]{6})([0-9a-f]{2})$/i.exec(raw)
  if (hex8) {
    return hex8[2]!.toLowerCase() === 'ff' ? raw : `#${hex8[1]}`
  }
  const hex4 = /^#([0-9a-f]{3})([0-9a-f])$/i.exec(raw)
  if (hex4) {
    return hex4[2]!.toLowerCase() === 'f' ? raw : `#${hex4[1]}`
  }
  return raw
}

export function resolveOverlayThemeColors(terminal: TerminalWithInternalCore): OverlayThemeColors {
  const liveColors = terminal._core?._themeService?.colors
  const theme = terminal.options.theme
  const fg = liveColors?.foreground?.css || theme?.foreground || '#ffffff'
  const bg = resolveOpaqueOverlayBackground(liveColors?.background?.css || theme?.background)
  const inverseCaret = terminal.modes?.showCursor === false
  const cursorColor = inverseCaret ? fg : liveColors?.cursor?.css || theme?.cursor || fg
  const cursorAccent = inverseCaret
    ? bg
    : liveColors?.cursorAccent?.css || theme?.cursorAccent || bg
  return { fg, bg, cursorColor, cursorAccent }
}

function resolveCellTextColor(fg: string, style: PredictiveEchoStyle): string {
  if (style === 'dim') {
    return `color-mix(in srgb, ${fg} 55%, transparent)`
  }
  if (style === 'underline') {
    return `color-mix(in srgb, ${fg} 92%, transparent)`
  }
  return fg
}

export function createOverlayCellElement(className: string): HTMLSpanElement {
  const el = document.createElement('span')
  el.className = className
  el.style.position = 'absolute'
  el.style.top = '0'
  el.style.left = '0'
  el.style.whiteSpace = 'pre'
  el.style.overflow = 'hidden'
  el.style.boxSizing = 'border-box'
  return el
}

export function createOverlayLayerDom(): {
  root: HTMLDivElement
  cursor: HTMLSpanElement
  mask: HTMLSpanElement
} {
  const root = document.createElement('div')
  root.className = 'topo-predictive-echo-layer'
  root.setAttribute('aria-hidden', 'true')
  // Sit above WebGL/DOM terminal rows but below xterm's `.xterm-helpers` (z-index: 5) for IME preedit.
  Object.assign(root.style, {
    position: 'absolute',
    inset: '0',
    pointerEvents: 'none',
    overflow: 'hidden',
    zIndex: '4',
    contain: 'layout style',
    display: 'none'
  })
  const cursor = createOverlayCellElement('topo-predictive-echo-cursor')
  cursor.style.pointerEvents = 'none'
  cursor.style.opacity = '0.85'
  cursor.style.zIndex = '1'
  const mask = createOverlayCellElement('topo-predictive-echo-cursor-mask')
  mask.style.display = 'none'
  root.appendChild(mask)
  root.appendChild(cursor)
  return { root, cursor, mask }
}

export function applyOverlayCellStyle(
  el: HTMLSpanElement,
  kind: 'char' | 'erase',
  style: PredictiveEchoStyle,
  fg: string
): void {
  if (kind === 'erase') {
    el.style.textDecoration = 'none'
    el.style.color = fg
    return
  }
  el.style.color = resolveCellTextColor(fg, style)
  if (style === 'underline') {
    el.style.textDecoration = 'underline'
    el.style.textDecorationStyle = 'dotted'
    el.style.textUnderlineOffset = '2px'
  } else {
    el.style.textDecoration = 'none'
  }
}
