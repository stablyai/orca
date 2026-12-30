import type { TerminalDocumentScope, TerminalDocumentSelection } from '../document-scope'
import { notify } from '../host-bridge/host-notify'
import { cancelSelect } from './selection-mode'
import { repositionOverlay } from './selection-overlay'
import { applyXtermSelection, selectionColumnsChanged } from './selection-range'

export function startSelectionMenuButtons(scope: TerminalDocumentScope) {
  // Drags replace an end; moved rows edit it in place. Same two objects: still Select all.
  let selectAllEnds: Pick<TerminalDocumentSelection, 'anchor' | 'focus'> | null = null
  scope.btnCopy!.addEventListener('click', function (e) {
    e.preventDefault()
    e.stopPropagation()
    if (!scope.term) {
      return
    }
    // Copy can arrive between a row overwrite and the next observer frame.
    if (selectionColumnsChanged(scope)) {
      applyXtermSelection(scope)
      repositionOverlay(scope)
    }
    let text = scope.term.getSelection ? scope.term.getSelection() : ''
    if (
      selectAllEnds &&
      scope.sel?.anchor === selectAllEnds.anchor &&
      scope.sel.focus === selectAllEnds.focus
    ) {
      // xterm adds a line break for every empty row below the output.
      let end = text.length
      while (text[end - 1] === '\n') {
        end -= text[end - 2] === '\r' ? 2 : 1
      }
      text = text.slice(0, end)
    }
    if (text && text.length > 0) {
      notify(scope, { type: 'selection', text })
    } else {
      cancelSelect(scope)
    }
  })
  scope.btnSelAll!.addEventListener('click', function (e) {
    e.preventDefault()
    e.stopPropagation()
    if (!scope.term) {
      return
    }
    try {
      scope.term.selectAll()
      const b = scope.term.buffer.active
      scope.sel = {
        anchor: { col: 0, row: 0 },
        focus: { col: scope.term.cols - 1, row: b.length - 1 },
        activeHandle: null
      }
      selectAllEnds = { anchor: scope.sel.anchor, focus: scope.sel.focus }
      repositionOverlay(scope)
    } catch {}
  })
}
