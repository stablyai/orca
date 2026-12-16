import type { Terminal } from '@xterm/xterm'
import type { PtyCellSize } from '../../../../../../shared/terminal/pty/pty-cell-size'
import { onPaneFitSucceeded } from '@/lib/pane-manager/terminal-fit/pane-fit-webgl-attach-signal'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

const measurements = new WeakMap<Terminal, { session: ConnectPanePtySession; cell?: PtyCellSize }>()

export function trackPtyCellSize(session: ConnectPanePtySession): () => void {
  const terminal = session.pane.terminal
  const entry = { session, cell: readCellSize(terminal) }
  measurements.set(terminal, entry)
  return () => {
    if (measurements.get(terminal) === entry) {
      measurements.delete(terminal)
    }
  }
}

function readCellSize(terminal: Terminal): PtyCellSize | undefined {
  const cell = terminal.dimensions?.device.cell
  // xterm mutates the same dimensions object when fonts or display density change.
  return cell && cell.width > 0 && cell.height > 0
    ? { width: cell.width, height: cell.height }
    : undefined
}

export function measurePtyCellSize(terminal: Terminal): PtyCellSize | undefined {
  const cell = readCellSize(terminal)
  const entry = measurements.get(terminal)
  if (entry && cell) {
    entry.cell = cell
  }
  return cell
}

// A fit can change device pixels without firing xterm's grid resize event.
onPaneFitSucceeded(({ terminal }) => {
  const entry = measurements.get(terminal)
  const cell = terminal.dimensions?.device.cell
  if (
    !entry ||
    !cell ||
    cell.width <= 0 ||
    cell.height <= 0 ||
    (entry.cell?.width === cell.width && entry.cell.height === cell.height)
  ) {
    return
  }
  const { session } = entry
  if (
    session.disposed ||
    session.suppressStructuralReplayPtyResize ||
    session.suppressViewportClaimTerminalResize ||
    !session.transport.getPtyId()
  ) {
    return
  }
  session.forwardPtyResize(terminal.cols, terminal.rows, { claim: false })
})
