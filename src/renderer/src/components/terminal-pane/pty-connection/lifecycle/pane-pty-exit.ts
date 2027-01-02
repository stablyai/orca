import {
  getTerminalNoticeLifetime,
  retireTerminalNoticeLifetime
} from '@/store/terminals/retirement/terminal-notice-lifetime'
import { isFocusInsideOrUnclaimed } from '@/lib/pane-manager/pane-focus/pane-overlay-focus'
import { scheduleRuntimeGraphSync } from '@/runtime/sync-runtime-graph/graph-sync-scheduler'
import { useAppStore } from '@/store'
import { isPaneSleepingInView } from '@/lib/workspace/sleep/worktree-sleep-intent'
import {
  consumeCommittedPtyShutdownExit,
  deferPtyShutdownExit,
  isHostPtySleepPending
} from '../../pty-transport/shutdown/pty-shutdown-exit-deferral'
import { POST_REPLAY_MODE_RESET } from '../../../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { isProvenProcessExit } from '../../../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { noteArmsHibernatedPaneWake } from './hibernated-pane-wake'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PanePtyExitSession, PanePtyExitStateSession } from './pane-pty-exit-session'
import {
  isPtyExitHostLost,
  isPtyExitSleptLate,
  isPtyExitHostStopping,
  isPtyExitReplacedByRestart
} from '../../pty-transport/delivery/pty-exit-delivery'
import {
  armRestartReplacement,
  armSleptReplacement,
  offerSleptReplacement
} from '../spawn/restart-replacement-on-show'
import { noteHiddenAgentResumePtyEnded } from '../spawn/hidden-agent-resume-deferral'
import { expectExitedSolePaneClose, expectExitedSplitPaneClose } from './exited-split-pane-close'
import { noticeEndedShellUnlessHostStops } from './stopped-host-ended-notice'
import { handlePaneWslDistroNotFoundExit } from './pane-wsl-distro-not-found'
import { readTerminalEndedAgent } from '../../agent-exit/terminal-ended-agent'

export type PanePtyExit = {
  handledExitPtyId: string | null
  onExit: (ptyId: string, exitCode?: number, opts?: { preserveRendererBinding?: boolean }) => void
  focusSurvivingPtyPaneAfterKeptExit: () => void
}

export function initializePanePtyExit(session: PanePtyExitStateSession): void {
  session.focusSurvivingPtyPaneAfterKeptExit = (): void => {
    if (session.manager.getActivePane()?.id !== session.pane.id) {
      return
    }
    const hasPtyBinding = (paneId: number): boolean =>
      Boolean(session.deps.paneTransportsRef.current.get(paneId)?.getPtyId())
    const repairedActiveLeafId =
      useAppStore.getState().terminalLayoutsByTabId[session.deps.tabId]?.activeLeafId ?? null
    const repairedActivePaneId = repairedActiveLeafId
      ? session.manager.getNumericIdForLeaf(repairedActiveLeafId)
      : null
    const targetPaneId =
      repairedActivePaneId !== null &&
      repairedActivePaneId !== session.pane.id &&
      hasPtyBinding(repairedActivePaneId)
        ? repairedActivePaneId
        : (session.manager
            .getPanes()
            .find((candidate) => candidate.id !== session.pane.id && hasPtyBinding(candidate.id))
            ?.id ?? null)
    if (targetPaneId !== null) {
      // Retain newborn split failures for diagnostics, moving focus to a sibling with a live PTY.
      session.manager.setActivePane(targetPaneId, {
        focus:
          session.deps.isActiveRef.current &&
          session.deps.isVisibleRef.current &&
          isFocusInsideOrUnclaimed(session.pane.container)
      })
    }
  }

  // Deduplicate direct reconcile and transport exits by PTY ID; a later replacement ID must retain its own exit handling.
  session.handledExitPtyId = null
  // Only genuine fresh, never-typed PTYs keep startup errors visible; dead reattached sessions must still close normally.
  session.spawnedFreshPtyId = null
}

/** A tab's sole pane keeps a dead terminal it freshly spawned and the user never typed into. */
function keepsUntouchedFreshPane(
  session: Pick<ConnectPanePtySession, 'spawnedFreshPtyId' | 'lastTerminalInputAt'>,
  ptyId: string
): boolean {
  return session.spawnedFreshPtyId === ptyId && !Number.isFinite(session.lastTerminalInputAt)
}

/** Bound consecutive host-loss respawns so a crash-looping PTY host cannot spin a visible pane. */
const HOST_LOST_REPLACEMENT_COOLDOWN_MS = 10_000

export function bindPanePtyExit(session: PanePtyExitSession): void {
  let lastHostLostReplacementAt = -Infinity
  // Ended by a given-up sleep before this window heard that it had failed; holds for whoever reports the exit first.
  let sleptBeforeRollbackPtyId: string | null = null
  session.onExit = (
    ptyId: string,
    exitCode = 0,
    opts: { preserveRendererBinding?: boolean } = {}
  ): void => {
    if (session.handledExitPtyId === ptyId) {
      return
    }
    if (
      session.deps.isPtyShutdownPending(ptyId) ||
      isHostPtySleepPending(ptyId, session.runtimeEnvironmentId)
    ) {
      // Why: the transport emits exit once; replay it only after a verified commit so rollback keeps renderer state retryable.
      const sleptLate = sleptBeforeRollbackPtyId === ptyId || isPtyExitSleptLate(ptyId)
      deferPtyShutdownExit(ptyId, (settlement) => {
        if (settlement === 'committed') {
          sleptBeforeRollbackPtyId = null
          session.onExit(ptyId, exitCode, { preserveRendererBinding: true })
        } else if (sleptLate) {
          sleptBeforeRollbackPtyId = ptyId
          // Once the failed sleep has put its workspace back, or that would start a shell in the ended tab.
          setTimeout(() => {
            if (!session.disposed && sleptBeforeRollbackPtyId === ptyId) {
              session.onExit(ptyId, exitCode)
            }
          })
        }
      })
      return
    }
    const sleptBeforeRollback = sleptBeforeRollbackPtyId === ptyId
    sleptBeforeRollbackPtyId = null
    const isUnverifiedExit = !isProvenProcessExit(exitCode)
    const preserveRendererBinding =
      opts.preserveRendererBinding === true ||
      consumeCommittedPtyShutdownExit(ptyId, session.runtimeEnvironmentId)
    const currentPaneTransport = session.deps.paneTransportsRef.current.get(session.pane.id)
    const currentPtyId = session.transport.getPtyId()
    if (
      (currentPaneTransport && currentPaneTransport !== session.transport) ||
      (currentPtyId !== null && currentPtyId !== ptyId)
    ) {
      // Late exits from replaced transports may clear only the exiting PTY’s ownership.
      session.handledExitPtyId = ptyId
      session.processExitStateByPtyId.delete(ptyId)
      if (!preserveRendererBinding && !isUnverifiedExit) {
        session.deps.clearTabPtyId(session.deps.tabId, ptyId)
      }
      session.deps.consumeSuppressedPtyExit(ptyId)
      scheduleRuntimeGraphSync()
      return
    }
    session.rendererSequence.resetForPtyExit(ptyId)
    session.predictiveEcho?.reset()
    if (!isUnverifiedExit) {
      session.predictiveEcho?.setForegroundProgram(null)
      session.transport.earlyPaste?.shellExited()
    }
    session.handledExitPtyId = ptyId
    // A replacement can reuse this id, so the notice must go with the process, not the id.
    session.deps.clearPaneProcessExit?.(session.pane.id, ptyId)
    noteHiddenAgentResumePtyEnded(session)
    const processExitState =
      session.processExitStateByPtyId.get(ptyId) ?? session.currentProcessExitState
    session.processExitStateByPtyId.delete(ptyId)
    // For good: the next terminal in this pane needs installPaneAgentCompletion first.
    session.agentCompletionCoordinator.dispose()
    session.dropSideEffectFactConsumer()
    // Clear the local mark too so a rebound PTY cannot skip hidden gating.
    session.releaseHiddenRendererPtyDelivery()
    const replacedByRestart = sleptBeforeRollback || isPtyExitReplacedByRestart(ptyId)
    const hostLost = isPtyExitHostLost(ptyId)
    // Synthetic host loss preserves leaf↔PTY identity for reconnect; confirmed restart or host-loss death permits replacement as a first spawn.
    if (!isUnverifiedExit || replacedByRestart || hostLost) {
      session.clearPanePtyFitBinding()
    }
    const isSuppressedExit =
      session.deps.consumeSuppressedPtyExit(ptyId) || preserveRendererBinding || replacedByRestart
    if (!isSuppressedExit) {
      void handlePaneWslDistroNotFoundExit({
        exitCode,
        freshLocalSpawn:
          session.runtimeEnvironmentId === null && session.spawnedFreshPtyId === ptyId,
        inputAttempted: processExitState.inputAttempt?.attempted === true,
        projectRuntime: session.projectRuntime,
        detector: processExitState.wslDistroNotFound,
        reportError: session.reportError
      })
    }
    const endedNotice =
      !isSuppressedExit && !isUnverifiedExit ? getTerminalNoticeLifetime(ptyId) : undefined
    if (!isSuppressedExit && !isUnverifiedExit) {
      session.clearExitedPanePtyLayoutBinding(ptyId)
    }
    session.deps.clearRuntimePaneTitle(session.deps.tabId, session.pane.id)
    if (!preserveRendererBinding && !isUnverifiedExit) {
      session.deps.clearTabPtyId(session.deps.tabId, ptyId)
    }
    if (endedNotice) {
      retireTerminalNoticeLifetime(endedNotice)
    }
    // Abrupt exits may omit title reset; always clear the cache countdown.
    session.deps.setCacheTimerStartedAt(session.cacheKey, null)
    const endedAgent =
      isSuppressedExit || isUnverifiedExit
        ? null
        : readTerminalEndedAgent(session.cacheKey, exitCode)
    useAppStore.getState().retireAgentStatusProcess(session.cacheKey, ptyId)
    useAppStore.getState().clearPaneForegroundAgent(session.cacheKey)
    // Republish PTY loss to the runtime graph immediately; CLI bindings cannot wait for an unrelated layout change.
    scheduleRuntimeGraphSync()
    if (isUnverifiedExit && !isSuppressedExit) {
      // Record unknown liveness before any close branch can remove the row.
      session.manager.setPaneGpuRendering(session.pane.id, true)
      session.deps.onPtyExitRef.current(ptyId, exitCode)
      if (isPtyExitHostStopping(ptyId)) {
        noticeEndedShellUnlessHostStops(session, ptyId)
      }
      const isWslPane =
        session.projectRuntime?.status === 'resolved' &&
        session.projectRuntime.runtime.kind === 'wsl'
      const now = Date.now()
      if (
        hostLost &&
        session.runtimeEnvironmentId === null &&
        !isWslPane &&
        now - lastHostLostReplacementAt >= HOST_LOST_REPLACEMENT_COOLDOWN_MS
      ) {
        lastHostLostReplacementAt = now
        // Local PTY host loss ends the process without closing the tab; replace on reveal so mounted hidden panes don't stay blank.
        armRestartReplacement(session, ptyId)
      }
      return
    }
    // Consume intentional-exit suppression before split close logic so in-place restart keeps its pane.
    if (isSuppressedExit) {
      // Why: the action that suppressed the exit owns whether the leaf binding
      // is a wake hint or should be discarded; runtime cleanup above is enough.
      session.manager.setPaneGpuRendering(session.pane.id, true)
      if (replacedByRestart) {
        // Nothing else will replace this process; the pane takes it back when shown.
        if (sleptBeforeRollback) {
          offerSleptReplacement(session, ptyId)
        } else {
          const arm = isPtyExitSleptLate(ptyId) ? armSleptReplacement : armRestartReplacement
          arm(session, ptyId)
        }
        return
      }
      const sleepingRecordEntry = session.getSleepingRecordForPane(useAppStore.getState())
      if (sleepingRecordEntry && noteArmsHibernatedPaneWake(sleepingRecordEntry.record)) {
        // Disarm input-eating modes on the dead frozen TUI, then arm its reveal wake.
        session.writeInputModeGround(POST_REPLAY_MODE_RESET)
        session.hibernatedWakeTarget = { ptyId, record: sleepingRecordEntry.record }
        const pendingWakeMatches =
          session.pendingHibernatedWakeTarget?.ptyId === ptyId &&
          session.pendingHibernatedWakeTarget.record === sleepingRecordEntry.record
        if (session.pendingHibernatedWakeTarget && !pendingWakeMatches) {
          session.pendingHibernatedWakeTarget = null
        }
        const isRevealed =
          session.deps.isVisibleRef.current && !isPaneSleepingInView(session.cacheKey)
        if (isRevealed || pendingWakeMatches) {
          // Consume wake after exit if reveal/mobile activation already raced arming; a second user event must not be required.
          queueMicrotask(() => {
            session.consumeHibernatedAgentWake()
          })
        }
      } else if (session.pendingHibernatedWakeTarget?.ptyId === ptyId) {
        session.pendingHibernatedWakeTarget = null
      }
      return
    }
    session.manager.setPaneGpuRendering(session.pane.id, true)
    // Only the exact console failure owns this overlay; other exits keep the existing newborn guards.
    const gitBashConsoleCapacityFailure =
      session.isNativeWindowsConpty &&
      session.runtimeEnvironmentId === null &&
      exitCode !== 0 &&
      session.spawnedFreshPtyId === ptyId &&
      !processExitState.inputAttempt.attempted &&
      processExitState.detector?.detected()
    if (gitBashConsoleCapacityFailure && session.deps.onPaneProcessDied) {
      session.deps.onPaneProcessDied({
        paneId: session.pane.id,
        startup: processExitState.startup,
        reason: 'git-bash-console-capacity'
      })
      return
    }
    if (endedAgent && session.deps.onPaneProcessDied) {
      // Keep the pane, even a tab's last one, so the agent's conversation can resume in it.
      session.deps.onPaneProcessDied({
        paneId: session.pane.id,
        exitCode,
        startup: processExitState.startup,
        reason: 'agent-terminal-ended',
        endedAgent
      })
      return
    }
    const panes = session.manager.getPanes()
    if (panes.length <= 1) {
      const runFallback = (): void => {
        const activeTransport = session.deps.paneTransportsRef.current.get(session.pane.id)
        const activePtyId = session.transport.getPtyId()
        if (
          session.disposed ||
          (activeTransport && activeTransport !== session.transport) ||
          (activePtyId !== null && activePtyId !== ptyId)
        ) {
          return
        }
        if (keepsUntouchedFreshPane(session, ptyId)) {
          session.deps.onPaneProcessDied?.({
            paneId: session.pane.id,
            startup: processExitState.startup,
            reason: 'ended'
          })
          return
        }
        session.deps.onPtyExitRef.current(ptyId, exitCode)
      }
      // Main owns local sole-pane exit close/keep rulings; defer to its frame with a bounded fallback.
      if (
        expectExitedSolePaneClose(
          {
            worktreeId: session.deps.worktreeId,
            tabId: session.deps.tabId,
            leafId: session.manager.getLeafId(session.pane.id),
            exitedPtyId: ptyId
          },
          runFallback,
          session.waitTeardowns
        )
      ) {
        return
      }
      runFallback()
      return
    }
    if (
      session.deps.isVisibleRef.current &&
      session.hadExistingPaneTransportAtConnect &&
      !session.restoredPtyIdForTransport &&
      !Number.isFinite(session.lastTerminalInputAt) &&
      !session.hasReceivedPtyOutput
    ) {
      // Keep visible newborn split failures; hidden no-output proves nothing under delivery gating and would strand a blank ghost pane.
      session.focusSurvivingPtyPaneAfterKeptExit()
      return
    }
    // Main closes the exited pane; the window removes it when main's frame does.
    if (
      expectExitedSplitPaneClose(
        {
          worktreeId: session.deps.worktreeId,
          tabId: session.deps.tabId,
          leafId: session.manager.getLeafId(session.pane.id)
        },
        session.waitTeardowns
      )
    ) {
      return
    }
    session.manager.closePane(session.pane.id)
  }
}
