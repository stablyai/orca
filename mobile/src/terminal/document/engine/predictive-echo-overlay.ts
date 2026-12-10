import type { PredictiveEchoOverlayState } from '../../../../../src/shared/terminal/predictive-echo/contracts'
import type { TerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentCell } from '../document-terminal-shape'
import { getCellHeight, getCellWidth } from '../viewport/cell-metrics'
import {
  paintDocumentCursor,
  readDocumentCursorCell,
  resolveDocumentBarCursorWidth,
  resolveDocumentCursorStyle,
  subscribeDocumentOverlayFocusChanges
} from './predictive-echo-overlay-cursor'
import {
  paintBox,
  resolveAnsiColor,
  resolveOpaqueBg,
  resolveStyledFg
} from './predictive-echo-overlay-style'

export type DocumentPredictiveEchoOverlay = {
  render: (state: PredictiveEchoOverlayState) => void
  hide: () => void
  dispose: () => void
}

/** Lazy cell overlay mounted inside `.xterm-screen` so mobile pan/pinch transforms apply natively. */
export function createDocumentPredictiveEchoOverlay(
  scope: TerminalDocumentScope
): DocumentPredictiveEchoOverlay {
  let layer: HTMLDivElement | null = null
  let cursorEl: HTMLSpanElement | null = null
  let cursorMaskEl: HTMLSpanElement | null = null
  let reusableCell: TerminalDocumentCell | undefined
  const cellPool: HTMLSpanElement[] = []
  let activeCount = 0
  let lastKey = ''
  let lastState: PredictiveEchoOverlayState | null = null
  let unsubscribeFocus: (() => void) | null = null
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
      const cursor = doc.createElement('span')
      cursor.className = 'orca-mobile-predictive-echo-cursor'
      cursor.style.cssText =
        'position:absolute;pointer-events:none;top:0;left:0;white-space:pre;overflow:hidden;box-sizing:border-box;z-index:1;text-decoration:none;display:none'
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
    lastState = null
    unsubscribeFocus?.()
    unsubscribeFocus = null
    if (cursorMaskEl) {
      cursorMaskEl.style.display = 'none'
    }
    if (visible && layer) {
      layer.style.display = 'none'
      visible = false
    }
  }

  const overlay: DocumentPredictiveEchoOverlay = {
    render(state) {
      if (disposed || !scope.term) {
        return
      }
      if (!state.visible) {
        hide()
        return
      }
      const term = scope.term
      const buf = term.buffer.active
      const liveRow = buf.cursorY
      const liveCol = buf.cursorX ?? 0
      const opts = term.options
      const liveColors = term._core?._themeService?.colors
      const fg = liveColors?.foreground?.css || opts.theme?.foreground || '#ffffff'
      const bg = resolveOpaqueBg(liveColors?.background?.css || opts.theme?.background)
      const inverseCaret = term.modes?.showCursor === false
      const cursorColor = inverseCaret ? fg : liveColors?.cursor?.css || opts.theme?.cursor || fg
      const cursorAccent = inverseCaret
        ? bg
        : liveColors?.cursorAccent?.css || opts.theme?.cursorAccent || bg
      const cursorStyle = resolveDocumentCursorStyle(term)
      const barWidth = cursorStyle === 'bar' ? resolveDocumentBarCursorWidth(term) : 0
      const predCol = Math.min(Math.max(0, state.cursorCol), Math.max(0, term.cols - 1))
      const predRow = Math.min(Math.max(0, state.cursorRow), Math.max(0, term.rows - 1))
      const showMask =
        liveRow >= 0 &&
        liveRow < term.rows &&
        liveCol >= 0 &&
        liveCol < term.cols &&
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
      const needsCursorCell =
        cursorStyle === 'block' || cursorStyle === 'underline' || cursorStyle === 'outline'
      const isBlock = cursorStyle === 'block'
      if (needsCursorCell) {
        reusableCell = reusableCell || buf.getNullCell?.()
      }
      const cursorCell = needsCursorCell
        ? readDocumentCursorCell(term, state, predRow, predCol, reusableCell, isBlock)
        : {
            drawCol: predCol,
            width: 1,
            char: '',
            bold: false,
            italic: false,
            decoration: '',
            dottedUnderline: false
          }
      const blockGlyphKey = isBlock
        ? `${cursorCell.char}:${cursorCell.bold ? 1 : 0}:${cursorCell.italic ? 1 : 0}:${cursorCell.decoration}:${cursorCell.dottedUnderline ? 1 : 0}`
        : ''
      const cursorKey = `${cursorStyle}:${barWidth}:${cursorColor}:${cursorAccent}:${cursorCell.drawCol}:${cursorCell.width}:${blockGlyphKey}`
      const maskKey = showMask
        ? `${maskCol}:${maskChars}:${maskWidth}:${maskBg}:${maskFg}:${maskExtra}`
        : ''
      const key = `${state.revision}|${liveRow}|${liveCol}|${buf.baseY}|${fg}|${bg}|${cursorKey}|${maskKey}`
      if (visible && key === lastKey) {
        return
      }
      lastKey = key
      lastState = state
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
        paintDocumentCursor(cursorEl, {
          style: cursorStyle,
          barWidth,
          cellW,
          cellH,
          row: predRow,
          cell: cursorCell,
          fontWeightBold: opts.fontWeightBold || 'bold',
          cursorColor,
          cursorAccent
        })
      }
      if (!visible) {
        root.style.display = 'block'
        visible = true
        unsubscribeFocus ??= subscribeDocumentOverlayFocusChanges(term, () => {
          if (!disposed && visible && lastState) {
            overlay.render(lastState)
          }
        })
      }
    },
    hide,
    dispose() {
      disposed = true
      visible = false
      lastKey = ''
      lastState = null
      unsubscribeFocus?.()
      unsubscribeFocus = null
      activeCount = cellPool.length = 0
      cursorEl = cursorMaskEl = null
      reusableCell = undefined
      layer?.parentNode?.removeChild(layer)
      layer = null
    }
  }

  return overlay
}
