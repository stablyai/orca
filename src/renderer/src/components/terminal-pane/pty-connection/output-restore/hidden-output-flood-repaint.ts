import { shouldWritePtyOutputForeground } from '../output/foreground-output-visibility'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase, HiddenRestoreProgress } from '../pane-session-field-groups'

export type HiddenOutputFloodRepaint = {
  isForegroundRestoreBackpressureContext: () => boolean
  noteHiddenOutputRestoreFloodBackpressure: () => void
  repaintHiddenOutputOnceQuiet: (opts?: { afterLastOutput?: boolean }) => void
}

type HiddenOutputFloodRepaintSession = PaneSessionBase &
  HiddenOutputFloodRepaint &
  HiddenRestoreProgress &
  Pick<ConnectPanePtySession, 'restoreFlood' | 'hiddenRestoreBudget'>

/** Output lost during the last ask was never disclosed, so it gets its own line and its own ask. */
export function noteOutputLostAgain(
  session: Pick<HiddenOutputFloodRepaintSession, 'hiddenRestore' | 'hiddenRestoreBudget'>
): void {
  if (session.hiddenRestoreBudget.endLastAsk()) {
    session.hiddenRestore.endLoss()
  }
}

export function bindHiddenOutputFloodRepaint(session: HiddenOutputFloodRepaintSession): void {
  // Own-restore backpressure markers must defer to quiet repaint rather than keep the snapshot fetch loop alive all flood.
  session.isForegroundRestoreBackpressureContext = function (): boolean {
    return (
      shouldWritePtyOutputForeground(session.deps.isVisibleRef.current) &&
      (session.hiddenRestore.inFlight !== null || session.restoreFlood.active)
    )
  }

  // Why one repaint: flood-dropped bytes leave a gap the live stream can't heal; once quiet, one snapshot restore repaints from main's authoritative buffer.
  session.noteHiddenOutputRestoreFloodBackpressure = function (): void {
    session.restoreFlood.extend()
    session.repaintHiddenOutputOnceQuiet()
  }

  session.repaintHiddenOutputOnceQuiet = function (opts): void {
    const ptyId = session.transport.getPtyId()
    if (ptyId === null) {
      return
    }
    session.restoreFlood.repaintOnceQuiet(
      session.pane.terminal,
      () => !session.disposed && session.transport.getPtyId() === ptyId,
      () => {
        if (opts?.afterLastOutput && session.hiddenRestore.isAbandonedRunning(ptyId)) {
          // Only one request runs at a time; wait for the old one without losing the quiet rule.
          session.repaintHiddenOutputOnceQuiet(opts)
          return
        }
        if (session.hiddenRestore.inFlight !== null) {
          // The running repaint's screen is older than this loss.
          session.hiddenRestore.requireFreshSnapshot()
        }
        const isLastAsk = session.hiddenRestoreBudget.endLastAsk() || opts?.afterLastOutput === true
        session.markHiddenOutputRestoreNeeded()
        if (isLastAsk && shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)) {
          session.hiddenRestoreBudget.noteLastAskSent()
          session.hiddenRestore.keepLossDisclosed()
        }
      },
      opts
    )
  }
}
