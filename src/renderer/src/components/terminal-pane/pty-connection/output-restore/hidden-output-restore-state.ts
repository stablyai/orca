import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type {
  PaneSessionBase,
  HiddenOutputRestore,
  HiddenRestoreProgress
} from '../pane-session-field-groups'
import { shouldWritePtyOutputForeground } from '../output/foreground-output-visibility'
import { cancelTerminalScrollIntentBufferRebuildCompletions } from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent-rebuild'
import { HiddenOutputRestoreProgress } from './hidden-output-restore-progress'
import { HiddenOutputRestoreQueue } from './hidden-output-restore-queue'
import { HiddenOutputRestoreBudget } from './hidden-output-restore-budget'
import { RestoreFloodCooldown } from './restore-flood-cooldown'
import { RestoredSnapshotBaseline } from './restored-snapshot-baseline'
import { PaneUnwrittenOutput } from './pane-unwritten-output'
import { noteOutputLostAgain } from './hidden-output-flood-repaint'
import { HiddenDropEpisodes } from './hidden-drop-episodes'
import { discardTerminalOutput } from '@/lib/pane-manager/terminal-output/pane-terminal-output-queue-registry'
import { hasHiddenGraphicsOutputGap } from '../output/hidden-graphics-delivery'

export type HiddenOutputRestoreState = {
  hiddenRestore: HiddenOutputRestoreProgress
  hiddenRestoreQueue: HiddenOutputRestoreQueue
  hiddenRestoreBudget: HiddenOutputRestoreBudget
  restoreFlood: RestoreFloodCooldown
  restoredSnapshot: RestoredSnapshotBaseline
  unwrittenOutput: PaneUnwrittenOutput
  hiddenDropEpisodes: HiddenDropEpisodes
  hiddenOutputSnapshotScrollRestore: {
    ptyId: string | null
    generation: number
    valid: boolean
    started: boolean
  } | null
  cancelHiddenOutputSnapshotScrollRestore: () => void
  scheduleHiddenOutputRestoreDeferredRetry: () => void
  clearHiddenOutputRestoreState: () => void
  cancelSnapshotScrollRestore: () => void
  certifiedDeadRestoreRecoveryRequested: boolean
  markHiddenOutputRestoreNeeded: () => void
  markHiddenOutputRestoreAfterGap: (ptyId?: string | null, generation?: number) => boolean
  resetHiddenOutputRestoreIfPtyChanged: () => void
}

export function initializeHiddenOutputRestoreState(
  session: HiddenOutputRestoreState & Pick<ConnectPanePtySession, 'pane'>
): void {
  session.hiddenRestore = new HiddenOutputRestoreProgress(session.pane.terminal)
  session.hiddenRestoreQueue = new HiddenOutputRestoreQueue()
  session.hiddenRestoreBudget = new HiddenOutputRestoreBudget()
  session.restoreFlood = new RestoreFloodCooldown()
  session.restoredSnapshot = new RestoredSnapshotBaseline()
  session.unwrittenOutput = new PaneUnwrittenOutput()
  session.hiddenDropEpisodes = new HiddenDropEpisodes()
  session.hiddenOutputSnapshotScrollRestore = null
  // One recovery re-kick per xterm instance. Generation-aware cooldown and
  // window-cap retries keep a fresh-but-wedged replacement from fossilizing.
  session.certifiedDeadRestoreRecoveryRequested = false
}

type HiddenOutputRestoreDemandSession = HiddenOutputRestorePtyResetSession &
  HiddenRestoreProgress &
  Pick<
    ConnectPanePtySession,
    | 'canUseHiddenOutputSnapshot'
    | 'requestHiddenOutputRestoreIfNeeded'
    | 'markHiddenOutputRestoreAfterGap'
    | 'transportStreamGeneration'
    | 'revokeHiddenGraphicsAfterGap'
    | 'legacyRelayBridgePtyId'
    | 'hiddenRestoreBudget'
  >

export function bindHiddenOutputRestoreDemand(session: HiddenOutputRestoreDemandSession): void {
  session.markHiddenOutputRestoreNeeded = function (): void {
    const ptyId = session.transport.getPtyId()
    if (!session.canUseHiddenOutputSnapshot(ptyId)) {
      return
    }
    if (session.hiddenRestore.ptyId !== null && session.hiddenRestore.ptyId !== ptyId) {
      session.clearHiddenOutputRestoreState()
    }
    noteOutputLostAgain(session)
    session.hiddenRestore.owe(ptyId)
    if (shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)) {
      session.requestHiddenOutputRestoreIfNeeded()
    } else {
      session.hiddenRestore.endLoss()
    }
  }

  session.markHiddenOutputRestoreAfterGap = (
    ptyId: string | null = session.transport.getPtyId(),
    generation: number = session.transportStreamGeneration
  ): boolean => {
    if (
      session.disposed ||
      ptyId !== session.transport.getPtyId() ||
      generation !== session.transportStreamGeneration ||
      session.deps.paneTransportsRef.current.get(session.pane.id) !== session.transport ||
      !session.canUseHiddenOutputSnapshot(ptyId)
    ) {
      return false
    }
    const revoked = session.revokeHiddenGraphicsAfterGap(ptyId)
    // The legacy relay owns its replay and sends the screen before later data.
    if (
      ptyId !== session.legacyRelayBridgePtyId ||
      !hasHiddenGraphicsOutputGap(session.transport, ptyId)
    ) {
      session.markHiddenOutputRestoreNeeded()
    }
    return revoked
  }
}

type HiddenOutputRestoreResetSession = PaneSessionBase &
  HiddenOutputRestore &
  Pick<ConnectPanePtySession, 'hiddenStartupRendererQueryPending' | 'hiddenRendererStateDirty'>

export function bindHiddenOutputRestoreReset(session: HiddenOutputRestoreResetSession): void {
  session.scheduleHiddenOutputRestoreDeferredRetry = function (): void {
    if (
      session.disposed ||
      session.hiddenRestore.retryScheduled ||
      !shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)
    ) {
      return
    }
    if (!session.hiddenRestoreBudget.spendDeferredRetry()) {
      const { ptyId } = session.hiddenRestore
      if (ptyId !== null) {
        session.abandonHiddenOutputRestoreAndDrainPendingForeground(ptyId)
      } else {
        session.clearHiddenOutputRestoreState()
        session.writeRestoreUnavailableWarning()
      }
      return
    }
    // Why: a null snapshot usually means remote output was still mutating; retry after one quiet tick instead of spinning.
    session.hiddenRestore.scheduleRetry(() => {
      if (session.disposed || !session.hiddenRestore.needed) {
        return
      }
      session.hiddenRestore.allowRetry()
      session.requestHiddenOutputRestoreIfNeeded()
    })
  }

  session.clearHiddenOutputRestoreState = function (): void {
    session.cancelSnapshotScrollRestore()
    session.hiddenRestoreQueue.clear()
    session.hiddenRestore.reset()
    session.hiddenRestore.endLoss()
    session.hiddenRestoreBudget.reset()
    session.hiddenStartupRendererQueryPending = ''
    session.hiddenRendererStateDirty = false
  }

  session.cancelSnapshotScrollRestore = function (): void {
    session.pendingHiddenSnapshotFit?.cancel()
    session.pendingHiddenSnapshotFit = null
    const scrollRestore = session.hiddenOutputSnapshotScrollRestore
    if (!scrollRestore) {
      return
    }
    scrollRestore.valid = false
    session.hiddenOutputSnapshotScrollRestore = null
    if (scrollRestore.started) {
      cancelTerminalScrollIntentBufferRebuildCompletions(session.pane.terminal)
    }
    // Why: invalidation suppresses restoration, but queued bytes still own the bracket until their FIFO sentinels prove parsing finished.
  }
  session.cancelHiddenOutputSnapshotScrollRestore = session.cancelSnapshotScrollRestore
}

type HiddenOutputRestorePtyResetSession = PaneSessionBase &
  Pick<
    ConnectPanePtySession,
    | 'resetHiddenOutputRestoreIfPtyChanged'
    | 'hiddenRestore'
    | 'clearHiddenOutputRestoreState'
    | 'restoredSnapshot'
    | 'clearPaneMode2031State'
    | 'restoreFlood'
  >

export function bindHiddenOutputRestorePtyReset(session: HiddenOutputRestorePtyResetSession): void {
  session.resetHiddenOutputRestoreIfPtyChanged = function (): void {
    if (session.hiddenRestore.ptyId === null) {
      return
    }
    if (session.transport.getPtyId() !== session.hiddenRestore.ptyId) {
      // Why: renderer backlog is tied to the old PTY stream; after reattach it must not delay or replay before the new PTY.
      session.clearHiddenOutputRestoreState()
      session.restoredSnapshot.clear()
      session.clearPaneMode2031State()
      // Why: flood-backpressure evidence is per PTY stream too.
      session.restoreFlood.reset()
      discardTerminalOutput(session.pane.terminal)
    }
  }
}
