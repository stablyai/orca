import { matchTrailingDirListingSize } from './dir-listing-size-token'
import { scheduleDocumentFrame } from './document-frame-registry'
import type { TerminalDocumentScope } from './document-scope'
import type { TerminalDocumentDecoration, TerminalDocumentLine } from './document-terminal-shape'

// Visual-only dim of trailing directory-listing sizes. The buffer, selection and copy stay byte-identical.

type SizeDimState = {
  enabled: boolean
  scheduled: boolean
  decorations: TerminalDocumentDecoration[]
}

const sizeDims = new WeakMap<TerminalDocumentScope, SizeDimState>()

function sizeDimOf(scope: TerminalDocumentScope): SizeDimState {
  let state = sizeDims.get(scope)
  if (!state) {
    state = { enabled: false, scheduled: false, decorations: [] }
    sizeDims.set(scope, state)
  }
  return state
}

/** The cells a string range covers. Unwritten cells read as spaces; wide-character tails hold no text. */
export function cellRangeOfText(
  line: TerminalDocumentLine,
  start: number,
  end: number
): { col: number; width: number } | null {
  let read = 0
  let first = -1
  for (let col = 0; col < line.length; col++) {
    const cell = line.getCell?.(col)
    const width = cell?.getWidth?.() ?? 1
    if (!cell || width === 0) {
      continue
    }
    if (first === -1 && read >= start) {
      first = col
    }
    read += cell.getChars?.().length || 1
    if (first !== -1 && read >= end) {
      return { col: first, width: col + width - first }
    }
  }
  return null
}

function disposeQuietly(disposable: { dispose: () => void } | undefined) {
  try {
    disposable?.dispose()
  } catch {}
}

export function clearSizeDimDecorations(scope: TerminalDocumentScope) {
  const state = sizeDimOf(scope)
  const decorations = state.decorations
  state.decorations = []
  for (const decoration of decorations) {
    // Disposing a decoration leaves its marker in the buffer.
    disposeQuietly(decoration.marker)
    disposeQuietly(decoration)
  }
}

function refreshSizeDimDecorations(scope: TerminalDocumentScope) {
  const state = sizeDimOf(scope)
  state.scheduled = false
  clearSizeDimDecorations(scope)
  const term = scope.term
  if (!state.enabled || !term?.registerMarker || !term.registerDecoration) {
    return
  }
  const buffer = term.buffer.active
  const cursorRow = buffer.baseY + buffer.cursorY
  const background = scope.terminalTheme.background || scope.defaultTheme.background || '#1a1b26'
  // The rows on screen, which are scrollback rows while the reader is scrolled up.
  for (let row = buffer.viewportY; row < buffer.viewportY + term.rows; row++) {
    const line = buffer.getLine(row)
    const size = line && matchTrailingDirListingSize(line.translateToString(false))
    const cells = size && cellRangeOfText(line, size.start, size.end)
    if (!cells) {
      continue
    }
    const marker = term.registerMarker(row - cursorRow)
    const decoration =
      marker && term.registerDecoration({ marker, x: cells.col, width: cells.width, layer: 'top' })
    if (!decoration) {
      // xterm gives none on the alternate screen.
      disposeQuietly(marker)
      continue
    }
    decoration.onRender((element) => {
      element.style.background = background
      element.style.opacity = '0.62'
      element.style.pointerEvents = 'none'
    })
    state.decorations.push(decoration)
  }
}

export function scheduleSizeDimRefresh(scope: TerminalDocumentScope) {
  const state = sizeDimOf(scope)
  if (!state.enabled || state.scheduled) {
    return
  }
  state.scheduled = scheduleDocumentFrame(scope, () => refreshSizeDimDecorations(scope)) !== -1
}

export function setDimDirListingSizes(scope: TerminalDocumentScope, enabled: boolean) {
  sizeDimOf(scope).enabled = enabled
  if (enabled) {
    scheduleSizeDimRefresh(scope)
  } else {
    clearSizeDimDecorations(scope)
  }
}
