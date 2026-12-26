import type { Terminal } from '@xterm/xterm'
import { onOverrideChange } from '@/lib/pane-manager/terminal-fit/mobile-fit-overrides'
import {
  DESKTOP_FIT_RESIZE_SUPPRESSION_MS,
  type PtyCellSize
} from '../../../../../../shared/terminal/pty/pty-cell-size'
import { onPaneFitSucceeded } from '@/lib/pane-manager/terminal-fit/pane-fit-webgl-attach-signal'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'

type PtyCellSizeSession = PaneSessionBase &
  Pick<
    ConnectPanePtySession,
    'suppressStructuralReplayPtyResize' | 'suppressViewportClaimTerminalResize' | 'forwardPtyResize'
  >

type Measurement = {
  session: PtyCellSizeSession
  cell?: PtyCellSize
  retry?: ReturnType<typeof setTimeout>
}

const measurements = new WeakMap<Terminal, Measurement>()
let suppressedUntil = 0

// Main suppresses resizes across the window while desktop control is being restored.
onOverrideChange(({ mode }) => {
  if (mode === 'desktop-fit') {
    suppressedUntil = performance.now() + DESKTOP_FIT_RESIZE_SUPPRESSION_MS
  }
})

export function trackPtyCellSize(session: PtyCellSizeSession): () => void {
  const terminal = session.pane.terminal
  const entry: Measurement = { session }
  measurements.set(terminal, entry)
  return () => {
    clearTimeout(entry.retry)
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

function deferDuringSuppression(terminal: Terminal, entry: Measurement): boolean {
  const remaining = suppressedUntil - performance.now()
  if (remaining <= 0) {
    return false
  }
  entry.retry ??= setTimeout(() => {
    entry.retry = undefined
    refreshPtyCellSize(terminal)
  }, Math.ceil(remaining))
  return true
}

export function measurePtyCellSize(terminal: Terminal, mode?: 'peek'): PtyCellSize | undefined {
  const cell = readCellSize(terminal)
  // Spawn may adopt an existing PTY without applying this measurement.
  if (mode === 'peek') {
    return cell
  }
  const entry = measurements.get(terminal)
  if (entry && cell && !deferDuringSuppression(terminal, entry)) {
    entry.cell = cell
  }
  return cell
}

// A fit can change device pixels without firing xterm's grid resize event.
export function refreshPtyCellSize(terminal: Terminal): void {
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
    !session.transport.getPtyId() ||
    deferDuringSuppression(terminal, entry)
  ) {
    return
  }
  session.forwardPtyResize(terminal.cols, terminal.rows, { claim: false })
}

onPaneFitSucceeded(({ terminal }) => refreshPtyCellSize(terminal))
