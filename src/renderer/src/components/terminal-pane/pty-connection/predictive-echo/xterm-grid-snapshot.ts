import type { IBuffer, IBufferCell, Terminal } from '@xterm/xterm'
import type {
  MutableGridCell,
  TerminalBufferKind,
  TerminalGridLine,
  TerminalGridSnapshot
} from '../../../../../../shared/terminal/predictive-echo/contracts'

type TerminalBufferSource = Pick<Terminal, 'cols' | 'rows' | 'modes' | 'buffer'>

/** Adapter exposing xterm's active buffer to `PredictiveEchoEngine` with a reused `IBufferCell`. */
export function createXtermGridSnapshot(terminal: TerminalBufferSource): TerminalGridSnapshot {
  let cachedBuffer: IBuffer | null = null
  let reusableCell: IBufferCell | undefined

  const getReusableCell = (buffer: IBuffer): IBufferCell | undefined => {
    if (cachedBuffer !== buffer) {
      cachedBuffer = buffer
      reusableCell = buffer.getNullCell()
    }
    return reusableCell
  }

  return {
    get cols() {
      return terminal.cols
    },
    get rows() {
      return terminal.rows
    },
    get bufferType(): TerminalBufferKind {
      return terminal.buffer.active.type === 'alternate' ? 'alternate' : 'normal'
    },
    get baseY() {
      return terminal.buffer.active.baseY
    },
    get viewportY() {
      return terminal.buffer.active.viewportY
    },
    get cursorX() {
      return terminal.buffer.active.cursorX
    },
    get cursorY() {
      return terminal.buffer.active.cursorY
    },
    get showCursor() {
      if (terminal.modes.showCursor) {
        return true
      }
      // Some TUI composers hide the hardware cursor (?25l) and draw an inverse caret at cursorX/cursorY.
      const buffer = terminal.buffer.active
      const line = buffer.getLine(buffer.baseY + buffer.cursorY)
      if (!line || buffer.cursorX < 0 || buffer.cursorX >= line.length) {
        return false
      }
      const cell = line.getCell(buffer.cursorX, getReusableCell(buffer))
      return Boolean(cell?.isInverse())
    },
    getLine(absRow: number): TerminalGridLine | null {
      const buffer = terminal.buffer.active
      const line = buffer.getLine(absRow)
      if (!line) {
        return null
      }
      return {
        isWrapped: line.isWrapped,
        length: line.length,
        readCell(col: number, out: MutableGridCell): boolean {
          if (col < 0 || col >= line.length) {
            return false
          }
          const cell = line.getCell(col, getReusableCell(buffer))
          if (!cell) {
            return false
          }
          out.char = cell.getChars() || ' '
          out.width = cell.getWidth()
          out.dim = Boolean(cell.isDim())
          return true
        }
      }
    }
  }
}
