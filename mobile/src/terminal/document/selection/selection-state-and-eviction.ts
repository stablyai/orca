import { elementInRoot } from '../document-host-seams'
import { cancelSelect } from './selection-mode'
import { notify } from '../host-bridge/host-notify'
import type { TerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentDisposable } from '../document-terminal-shape'

// Tap slop must exceed long-press slop so small finger jitter can cancel selection without dropping link/path taps.

// Track taps independently so cancelling long press cannot discard a valid short, jittery tap.

export function checkEviction(scope: TerminalDocumentScope) {
  if (scope.selMode !== 'select' || !scope.sel) {
    return
  }
  const oldest = Math.min(scope.sel.anchor.row, scope.sel.focus.row)
  if (oldest < 0) {
    notify(scope, { type: 'selection-evicted' })
    cancelSelect(scope)
  }
}

// Stored rows count from the oldest row kept, so they shift when the terminal drops rows.
function shiftForDroppedRows(scope: TerminalDocumentScope, count: number, links: boolean) {
  if (links) {
    scope.initialOscLinkRowOffset += count
  }
  if (scope.selMode === 'select' && scope.sel) {
    scope.sel.anchor.row -= count
    scope.sel.focus.row -= count
    checkEviction(scope)
  }
}

// Links are sorted by row, so only the tail moves; links on rows deleted above `from` go with them.
function shiftOscLinksFrom(scope: TerminalDocumentScope, from: number, count: number) {
  const links = scope.initialOscLinks
  const offset = scope.initialOscLinkRowOffset
  let end = links.length
  while (end > 0 && links[end - 1].row - offset >= from) {
    end--
    links[end].row += count
  }
  let start = end
  while (start > 0 && links[start - 1].row - offset >= from + count) {
    start--
  }
  links.splice(start, end - start)
}

// Moves the stored rows at or below `from` by `count`; returns whether a selection end moved.
function shiftRowsFrom(scope: TerminalDocumentScope, from: number, count: number, links: boolean) {
  if (links) {
    shiftOscLinksFrom(scope, from, count)
  }
  if (scope.selMode !== 'select' || !scope.sel) {
    return false
  }
  let moved = false
  for (const end of [scope.sel.anchor, scope.sel.focus]) {
    if (end.row >= from) {
      end.row += count
      moved = true
    }
  }
  return moved
}

// Inserted and deleted rows emit no scroll and xterm keeps its highlight in place for them, so
// `onSelectionMoved` redraws both when they move the selection.
export function observeRowMoves(
  scope: TerminalDocumentScope,
  onSelectionMoved: () => void
): TerminalDocumentDisposable {
  const buffers = scope.term?._core?.buffers
  const tracked =
    <T>(shift: (rows: T, links: boolean) => void) =>
    (rows: T) => {
      if (!scope.rewrappingRows) {
        shift(
          rows,
          scope.initialOscLinkEvictionReady && scope.term?.buffer.active.type === 'normal'
        )
      }
    }
  const moveRows = (from: number, count: number, links: boolean) => {
    if (shiftRowsFrom(scope, from, count, links)) {
      onSelectionMoved()
    }
  }
  const observe = () => {
    const lines = buffers?.active.lines
    return [
      lines?.onTrim(tracked((count: number, links) => shiftForDroppedRows(scope, count, links))),
      lines?.onInsert(tracked(({ index, amount }, links) => moveRows(index, amount, links))),
      lines?.onDelete(
        tracked(({ index, amount }, links) => moveRows(index + amount, -amount, links))
      )
    ]
  }
  let rowChanges = observe()
  let shown = scope.term?.buffer.active.type
  // A reset or an alternate screen switch brings another row list.
  const switches = buffers?.onBufferActivate(() => {
    rowChanges.forEach((change) => change?.dispose?.())
    rowChanges = observe()
    const next = scope.term?.buffer.active.type
    // The selected rows belong to the other screen; xterm drops its own selection here too.
    if (next !== shown && scope.selMode === 'select') {
      cancelSelect(scope)
    }
    shown = next
  })
  return {
    dispose: () => {
      rowChanges.forEach((change) => change?.dispose?.())
      switches?.dispose?.()
    }
  }
}

export function startSelectionStateAndEviction(scope: TerminalDocumentScope) {
  scope.selectionOverlay = elementInRoot(scope.root, 'selection-overlay')
  scope.handleStart = elementInRoot(scope.root, 'sel-handle-start')
  scope.handleEnd = elementInRoot(scope.root, 'sel-handle-end')
  scope.selMenu = elementInRoot(scope.root, 'sel-menu')
  scope.btnCopy = elementInRoot(scope.root, 'sel-menu-copy')
  scope.btnSelAll = elementInRoot(scope.root, 'sel-menu-all')
}
