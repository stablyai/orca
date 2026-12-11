import type {
  PredictiveEchoOverlayState,
  PredictiveEchoStyle
} from '../../../../../src/shared/terminal/predictive-echo/contracts'
import type { TerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentCell } from '../document-terminal-shape'
import { unzoomedBoxPx } from '../terminal-text-unzoom'
import { getCellHeight, getCellWidth } from '../viewport/cell-metrics'

export type DocumentPredictiveEchoOverlay = {
  render: (state: PredictiveEchoOverlayState) => void
  hide: () => void
  dispose: () => void
}

function parseRgb(color: string | undefined): [number, number, number] | null {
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

function resolveOpaqueBg(bg: string | undefined): string {
  const rgb = parseRgb(bg)
  if (rgb) {
    return `rgb(${Math.round(rgb[0])},${Math.round(rgb[1])},${Math.round(rgb[2])})`
  }
  const t = bg ? bg.trim() : ''
  return t && t.toLowerCase() !== 'transparent' ? t : '#000000'
}

// Chrome 74 / iOS 15.1 safe dimming without CSS `color-mix()` or element opacity bleed.
function resolveStyledFg(fg: string, bg: string, style: PredictiveEchoStyle): string {
  const w = style === 'dim' ? 0.55 : style === 'underline' ? 0.92 : 1
  const f = w < 1 ? parseRgb(fg) : null
  const b = f ? parseRgb(bg) : null
  if (!f || !b) {
    return fg
  }
  const m = (i: number) => Math.round(f[i] * w + b[i] * (1 - w))
  return `rgb(${m(0)},${m(1)},${m(2)})`
}

const ANSI_KEYS =
  'black,red,green,yellow,blue,magenta,cyan,white,brightBlack,brightRed,brightGreen,brightYellow,brightBlue,brightMagenta,brightCyan,brightWhite'.split(
    ','
  )

function resolveAnsiColor(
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

function paintBox(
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

/** Lazy cell overlay mounted inside `.xterm-screen` so mobile pan/pinch transforms apply natively. */
export function createDocumentPredictiveEchoOverlay(
  scope: TerminalDocumentScope
): DocumentPredictiveEchoOverlay {
  let layer: HTMLDivElement | null = null
  let cursorEl: HTMLDivElement | null = null
  let cursorMaskEl: HTMLSpanElement | null = null
  let reusableCell: TerminalDocumentCell | undefined
  const cellPool: HTMLSpanElement[] = []
  let activeCount = 0
  let lastKey = ''
  let visible = false
  let disposed = false

  function ensureLayer(): HTMLDivElement | null {
    const screen = !disposed
      ? scope.term?.element?.querySelector<HTMLElement>('.xterm-screen')
      : null
    if (!screen) {
      return null
    }
    if (layer?.parentElement === screen) {
      return layer
    }
    const doc = screen.ownerDocument || document
    if (!layer) {
      const root = doc.createElement('div')
      root.className = 'orca-mobile-predictive-echo-layer'
      root.setAttribute('aria-hidden', 'true')
      root.style.cssText =
        'position:absolute;top:0;right:0;bottom:0;left:0;pointer-events:none;overflow:hidden;z-index:4;display:none'
      const mask = doc.createElement('span')
      mask.className = 'orca-mobile-predictive-echo-cursor-mask'
      mask.style.display = 'none'
      const cursor = doc.createElement('div')
      cursor.className = 'orca-mobile-predictive-echo-cursor'
      cursor.style.cssText =
        'position:absolute;pointer-events:none;top:0;left:0;width:2px;opacity:0.85;z-index:1'
      root.appendChild(mask)
      root.appendChild(cursor)
      layer = root
      cursorMaskEl = mask
      cursorEl = cursor
    }
    screen.appendChild(layer)
    return layer
  }

  function hide(): void {
    lastKey = ''
    if (cursorMaskEl) {
      cursorMaskEl.style.display = 'none'
    }
    if (visible && layer) {
      layer.style.display = 'none'
      visible = false
    }
  }

  return {
    render(state) {
      if (disposed || !scope.term) {
        return
      }
      if (!state.visible) {
        hide()
        return
      }
      const buf = scope.term.buffer.active
      const liveRow = buf.cursorY
      const liveCol = buf.cursorX ?? 0
      const opts = scope.term.options
      const liveColors = scope.term._core?._themeService?.colors
      const fg = liveColors?.foreground?.css || opts.theme?.foreground || '#ffffff'
      const bg = resolveOpaqueBg(liveColors?.background?.css || opts.theme?.background)
      const predCol = Math.min(Math.max(0, state.cursorCol), Math.max(0, scope.term.cols - 1))
      const predRow = Math.min(Math.max(0, state.cursorRow), Math.max(0, scope.term.rows - 1))
      const showMask =
        liveRow >= 0 &&
        liveRow < scope.term.rows &&
        liveCol >= 0 &&
        liveCol < scope.term.cols &&
        (liveRow !== predRow || liveCol !== predCol) &&
        !state.cells.some((c) => c.row === liveRow && c.col === liveCol)
      let maskCol = liveCol
      let maskChars = ' '
      let maskWidth = 1
      let maskBg = bg
      let maskFg = fg
      let maskExtra = ''
      if (showMask) {
        reusableCell = reusableCell || buf.getNullCell?.()
        const line = buf.getLine(buf.baseY + liveRow)
        let c = line?.getCell?.(maskCol, reusableCell)
        if (c?.getWidth?.() === 0 && maskCol > 0) {
          c = line?.getCell?.(--maskCol, reusableCell)
        }
        maskChars = c?.isInvisible?.() ? ' ' : c?.getChars?.() || ' '
        maskWidth = Math.max(1, c?.getWidth?.() ?? 1)
        if (c) {
          const ansi = liveColors?.ansi
          const bgRaw = c.isBgDefault()
            ? bg
            : resolveAnsiColor(
                Boolean(c.isBgRGB?.()),
                Boolean(c.isBgPalette?.()),
                c.getBgColor?.() ?? -1,
                ansi,
                opts.theme,
                bg
              )
          maskBg = resolveOpaqueBg(bgRaw)
          const fgPal = Boolean(c.isFgPalette?.())
          const rawCode = c.getFgColor?.() ?? -1
          const bright =
            c.isBold?.() &&
            fgPal &&
            rawCode >= 0 &&
            rawCode < 8 &&
            opts.drawBoldTextInBrightColors !== false
          const fgRaw = c.isFgDefault?.()
            ? fg
            : resolveAnsiColor(
                Boolean(c.isFgRGB?.()),
                fgPal,
                bright ? rawCode + 8 : rawCode,
                ansi,
                opts.theme,
                fg
              )
          maskFg = c.isDim?.() ? resolveStyledFg(fgRaw, maskBg, 'dim') : fgRaw
          const decs =
            `${c.isUnderline?.() ? ' underline' : ''}${c.isStrikethrough?.() ? ' line-through' : ''}${c.isOverline?.() ? ' overline' : ''}`.trim()
          maskExtra = `${c.isBold?.() ? `;font-weight:${opts.fontWeightBold || 'bold'}` : ''}${c.isItalic?.() ? ';font-style:italic' : ''}${decs ? `;text-decoration:${decs}` : ''}`
        }
      }
      const key = `${state.revision}|${liveRow}|${liveCol}|${buf.baseY}|${showMask ? `${maskCol}:${maskChars}:${maskWidth}:${maskBg}:${maskFg}:${maskExtra}` : ''}`
      if (visible && key === lastKey) {
        return
      }
      lastKey = key
      const root = ensureLayer()
      const cellW = getCellWidth(scope)
      const cellH = getCellHeight(scope)
      if (!root || !(cellW > 0) || !(cellH > 0)) {
        hide()
        return
      }
      root.style.fontFamily = opts.fontFamily || 'monospace'
      root.style.fontSize = `${opts.fontSize || 14}px`
      root.style.fontWeight = opts.fontWeight || 'normal'
      root.style.lineHeight = `${cellH}px`
      const styledFg = resolveStyledFg(fg, bg, state.style)
      const doc = root.ownerDocument || document
      const count = state.cells.length
      for (let i = 0; i < count; i++) {
        const cell = state.cells[i]
        let el = cellPool[i]
        if (!el) {
          el = doc.createElement('span')
          el.className = 'orca-mobile-predictive-echo-cell'
          root.appendChild(el)
          cellPool.push(el)
        }
        paintBox(
          el,
          cell.kind === 'erase' ? ' ' : cell.char,
          [cell.col * cellW, cell.row * cellH, cellW, cellH],
          bg,
          cell.kind === 'erase' ? fg : styledFg,
          cell.kind === 'char' && state.style === 'underline'
            ? ';text-decoration:underline;text-decoration-style:dotted'
            : ''
        )
      }
      for (let i = count; i < activeCount; i++) {
        cellPool[i].style.display = 'none'
      }
      activeCount = count
      if (cursorMaskEl) {
        if (showMask) {
          paintBox(
            cursorMaskEl,
            maskChars,
            [maskCol * cellW, liveRow * cellH, cellW * maskWidth, cellH],
            maskBg,
            maskFg,
            maskExtra
          )
        } else {
          cursorMaskEl.style.display = 'none'
        }
      }
      if (cursorEl) {
        cursorEl.style.backgroundColor = liveColors?.cursor?.css || opts.theme?.cursor || fg
        cursorEl.style.height = `${cellH}px`
        cursorEl.style.transform = `translate3d(${predCol * cellW}px,${predRow * cellH}px,0)`
      }
      if (!visible) {
        root.style.display = 'block'
        visible = true
      }
    },
    hide,
    dispose() {
      disposed = true
      visible = false
      lastKey = ''
      activeCount = cellPool.length = 0
      cursorEl = cursorMaskEl = null
      reusableCell = undefined
      layer?.parentNode?.removeChild(layer)
      layer = null
    }
  }
}
