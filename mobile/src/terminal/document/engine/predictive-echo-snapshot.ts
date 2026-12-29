import type {
  MutableGridCell,
  TerminalGridLine,
  TerminalGridSnapshot
} from '../../../../../src/shared/terminal/predictive-echo/contracts'
import type {
  TerminalDocumentBuffer,
  TerminalDocumentCell,
  TerminalDocumentTerminal
} from '../document-terminal-shape'

/** Adapts the mobile document's xterm terminal into `TerminalGridSnapshot` with a reused cell. */
export function createDocumentGridSnapshot(term: TerminalDocumentTerminal): TerminalGridSnapshot {
  let reusableCell: TerminalDocumentCell | undefined
  let reusableBuffer: TerminalDocumentBuffer | null = null

  function getReusableCell(buffer: TerminalDocumentBuffer): TerminalDocumentCell | undefined {
    if (reusableBuffer !== buffer) {
      reusableBuffer = buffer
      reusableCell = buffer.getNullCell ? buffer.getNullCell() : undefined
    }
    return reusableCell
  }

  return {
    get cols() {
      return term.cols
    },
    get rows() {
      return term.rows
    },
    get cursorX() {
      return term.buffer.active.cursorX ?? 0
    },
    get cursorY() {
      return term.buffer.active.cursorY
    },
    get baseY() {
      return term.buffer.active.baseY
    },
    get viewportY() {
      return term.buffer.active.viewportY
    },
    get bufferType() {
      return term.buffer.active.type === 'alternate' ? 'alternate' : 'normal'
    },
    get showCursor() {
      if (term.modes?.showCursor) {
        return true
      }
      const b = term.buffer.active
      const cx = b.cursorX ?? -1
      const line = b.getLine(b.baseY + b.cursorY)
      const cell =
        line && cx >= 0 && cx < line.length ? line.getCell?.(cx, getReusableCell(b)) : undefined
      return Boolean(cell?.isInverse())
    },
    getLine(absRow: number): TerminalGridLine | null {
      const b = term.buffer.active
      const line = b.getLine(absRow)
      if (!line) {
        return null
      }
      return {
        isWrapped: line.isWrapped,
        length: line.length,
        readCell(col: number, out: MutableGridCell): boolean {
          const cell =
            col >= 0 && col < line.length ? line.getCell?.(col, getReusableCell(b)) : undefined
          if (!cell) {
            return false
          }
          out.char = cell.getChars?.() || ' '
          out.width = cell.getWidth?.() ?? 1
          out.dim = Boolean(cell.isDim?.())
          return true
        }
      }
    }
  }
}
