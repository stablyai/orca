import { isBackendUnavailableError } from '@/runtime/hosts/wsl/wsl-distro-running-signal'
import { useAppStore } from '@/store/index'
import {
  NOT_REOPENED,
  reopenPaneAfterMissingReattach
} from '../startup/cold-restore-resume-startup'
import { writeStartupCwdFallbackNotice } from '../startup/startup-cwd-fallback-notice'
import { settleTerminalPaneRecovery } from '@/components/terminal-pane/render-health/recovery/terminal-pane-recovery'
import { armPaneOwnerRetry } from '../host-ownership/pane-owner-recovery'
import { warnTerminalLifecycleAnomaly } from '@/lib/terminal/layout/terminal-lifecycle-diagnostics'
import { isSshSessionGoneError } from '../../pty-transport/host-ownership/ssh-session-gone-verdict'
import { recordPtyConnectDiagnostic } from '../instrumentation/pty-connect-diagnostics'
import { toProcessExitStartup } from '../startup/process-exit-startup'
import type { DeferredSessionReattachConnectSession } from './deferred-session-reattach-connect-session'
import type { HeldPaneReopenOutcome } from '@/store/terminals/ownership/newer-daemon-hold-state'
import { holdForNewerDaemon } from '../spawn/newer-daemon-hold-pane'
import { holdForStoppedWslDistro, wslRestoreStartArgs } from '../spawn/wsl-distro-stopped-hold-pane'
import { parseWslDistroHold } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import { NEWER_DAEMON_HOLD_ERROR } from '../../../../../../shared/terminal/daemon/newer-daemon-hold'
import { PANE_NOT_LIVE_ERROR } from '../../../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { findDataAccountRefusal } from '#shared/agent-launch/environment/managed-data-account-resume'
import { holdInPlaceResumeUntilSettled } from '../startup/in-place-resume-hold'
import { mainStartsPane, startMainPaneOnFirstView } from '../spawn/main-starts-pane'
import { showPaneTerminalEnded } from '../spawn/main-pane-start-wait'
import { attachResumeCheck } from '../spawn/main-pane-resume-banner'
import {
  buildDeferredReattachConnectFields,
  declareReattachPendingSerializer
} from './reattach-pending-serializer'

import {
  awaitAgentStatusStartupSnapshot,
  isAgentStatusStartupSnapshotReady
} from '@/hooks/ipc-events/agent-status/agent-status-startup-snapshot'

const PANE_OWNER_UNVERIFIED_ERROR = 'terminal_pane_owner_unverified'
const PANE_OWNER_CHANGED_ERROR = 'terminal_pane_owner_changed'

/**
 * `afterMainStart` attaches to the terminal main just started for the pane.
 * `keepsOutput` is set for a pane whose terminal ended: true keeps its output instead of painting
 * saved history, false paints that below it.
 * `startIfGone` marks that start as only presumed, so a missing terminal still asks main for one.
 */
type ReattachOptions = {
  afterMainStart?: true
  keepsOutput?: boolean
  startIfGone?: true
  userAct?: true
  wslUserAct?: true
}

export function startDeferredSessionReattach(
  session: DeferredSessionReattachConnectSession,
  deferredReattachSessionId: string,
  options: ReattachOptions = {}
): void {
  void prepareDeferredSessionReattach(session, deferredReattachSessionId, options).catch(
    (error: unknown) => {
      if (!session.disposed) {
        session.reportError(errorMessage(error))
      }
    }
  )
}

async function prepareDeferredSessionReattach(
  session: DeferredSessionReattachConnectSession,
  deferredReattachSessionId: string,
  options: ReattachOptions
): Promise<void> {
  const generation = session.transportStreamGeneration
  let waitedForSnapshot = false
  if (
    !session.runtimeEnvironmentId &&
    !session.buildColdRestoreAgentResumeStartup() &&
    !isAgentStatusStartupSnapshotReady()
  ) {
    waitedForSnapshot = true
    await awaitAgentStatusStartupSnapshot()
  }
  if (
    session.disposed ||
    generation !== session.transportStreamGeneration ||
    (waitedForSnapshot &&
      session.deps.paneTransportsRef.current.get(session.pane.id) !== session.transport)
  ) {
    return
  }
  void connectDeferredSessionReattach(session, deferredReattachSessionId, options)
}

/** Resolves to what the reattach did, which a held pane's release reports. */
function connectDeferredSessionReattach(
  session: DeferredSessionReattachConnectSession,
  deferredReattachSessionId: string,
  options: ReattachOptions = {}
): Promise<HeldPaneReopenOutcome> {
  // Why: while this attach runs, a fallback that would ask main to start again is refused instead.
  const mainStartAttach = options.afterMainStart ? { keepsOutput: options.keepsOutput } : null
  session.mainStartAttach = mainStartAttach
  recordPtyConnectDiagnostic(`pane=${session.pane.id} -> REATTACH ${deferredReattachSessionId}`)

  const pendingSerializer = declareReattachPendingSerializer(session, deferredReattachSessionId)

  let expiredReattachError = false
  let backendUnavailable = false
  let paneNotLive = false
  let paneOwnerUnverified = false
  let paneOwnerChanged = false
  let heldByNewerDaemon = false
  let heldForStoppedDistro: ReturnType<typeof parseWslDistroHold> = null
  // Why: main started this pane's agent; the window's attach never resumes it a second time.
  const attachOnlyView = mainStartsPane(session)
  const resumeStartup = session.buildColdRestoreAgentResumeStartup()
  const coldRestoreStartup = attachOnlyView ? null : resumeStartup
  const resumedAgent = attachResumeCheck(session, coldRestoreStartup)
  const outputCallbacks = session.captureTransportOutputCallbacks(
    (message) => {
      if (isBackendUnavailableError(new Error(message))) {
        backendUnavailable = true
        return
      }
      if (isSshSessionGoneError(message)) {
        expiredReattachError = true
        return
      }
      if (message.includes(PANE_NOT_LIVE_ERROR)) {
        paneNotLive = true
        return
      }
      // Why local only: a paired host refuses for its own daemon, which this window cannot stop.
      if (!session.runtimeEnvironmentId && message.includes(NEWER_DAEMON_HOLD_ERROR)) {
        heldByNewerDaemon = true
        return
      }
      heldForStoppedDistro ??= session.runtimeEnvironmentId ? null : parseWslDistroHold(message)
      if (heldForStoppedDistro) {
        return
      }
      if (message.includes(PANE_OWNER_UNVERIFIED_ERROR) || findDataAccountRefusal(message)) {
        paneOwnerUnverified = true
      }
      if (message.includes(PANE_OWNER_CHANGED_ERROR)) {
        paneOwnerChanged = true
      }
      session.reportError(message)
    },
    // Why the resume even under main: it is what main ran, so a capacity retry resumes it again.
    toProcessExitStartup(resumeStartup ?? session.paneStartup),
    resumeStartup ?? session.paneStartup
  )
  session.reattachDeferral.begin(outputCallbacks.generation)
  session.transportConnectInFlightSince = Date.now()
  session.pendingSpawnDeferral = null
  const requestedUserResume = session.deps.isVisibleRef.current === true || options.userAct === true
  const wslArgs = wslRestoreStartArgs(
    session,
    options.userAct === true || options.wslUserAct === true
  )
  const reattachPromise = session.transport.connect({
    url: '',
    cols: session.cols,
    rows: session.rows,
    sessionId: deferredReattachSessionId,
    ...buildDeferredReattachConnectFields({
      session,
      coldRestoreStartup,
      requestedUserResume,
      wslArgs,
      attachOnlyView,
      afterMainStart: options.afterMainStart === true
    }),
    callbacks: outputCallbacks.callbacks
  })
  const isCurrentReattach = (): boolean =>
    !session.disposed &&
    session.deps.paneTransportsRef.current.get(session.pane.id) === session.transport &&
    outputCallbacks.generation === session.transportStreamGeneration
  const abandonPendingSerializer = (): Promise<void> =>
    pendingSerializer.abandon(outputCallbacks.generation)
  const startFreshInstead = (): Promise<HeldPaneReopenOutcome> =>
    reopenPaneAfterMissingReattach(session, coldRestoreStartup, resumedAgent)
  const retrySameTarget = (extra?: ReattachOptions): Promise<HeldPaneReopenOutcome> =>
    connectDeferredSessionReattach(session, deferredReattachSessionId, { ...options, ...extra })
  const retryHeldPane = async (): Promise<boolean> => {
    const transport = session.transport
    const recoveryGeneration = session.terminalRecoveryGeneration
    const paneKey = session.cacheKey
    const attempt = retrySameTarget()
    // The connect path captures the new stream generation synchronously.
    const streamGeneration = session.transportStreamGeneration
    const { reopened } = await attempt
    if (
      reopened &&
      !session.disposed &&
      session.cacheKey === paneKey &&
      session.transport === transport &&
      session.transportStreamGeneration === streamGeneration &&
      session.deps.paneTransportsRef.current.get(session.pane.id) === transport
    ) {
      settleTerminalPaneRecovery(session.deps.tabId, recoveryGeneration, 'success', {
        paneKey,
        ownerRetryConfirmed: true
      })
    }
    return reopened
  }

  void Promise.resolve(reattachPromise)
    .catch(() => null)
    .finally(() => {
      session.transportConnectInFlightSince = null
    })
  const outcome = Promise.resolve(reattachPromise)
    .then(async (result): Promise<HeldPaneReopenOutcome> => {
      if (!isCurrentReattach()) {
        await abandonPendingSerializer()
        return NOT_REOPENED
      }
      const deferral = result ? null : session.pendingSpawnDeferral
      session.pendingSpawnDeferral = null
      if (deferral) {
        await abandonPendingSerializer()
        if (isCurrentReattach()) {
          const extra =
            wslArgs.wslPassiveRestore !== true ? { ...options, wslUserAct: true as const } : options
          session.enterSpawnDeferredSleep(
            deferral,
            coldRestoreStartup,
            {},
            requestedUserResume,
            () =>
              retrySameTarget(extra).then((res) =>
                res.reopened ? (session.transport.getPtyId() ?? deferredReattachSessionId) : null
              )
          )
        }
        return NOT_REOPENED
      }
      if (!result && (heldByNewerDaemon || heldForStoppedDistro)) {
        await abandonPendingSerializer()
        if (isCurrentReattach() && heldForStoppedDistro) {
          // Start is the user's act: this reconnect may start the distro.
          holdForStoppedWslDistro(session, deferredReattachSessionId, heldForStoppedDistro, () =>
            retrySameTarget({ userAct: true })
          )
        } else if (isCurrentReattach()) {
          holdForNewerDaemon(session, deferredReattachSessionId, () => retrySameTarget())
        }
        return NOT_REOPENED
      }
      // The terminal service keeps the shell. The reconnect pass needs its saved ID.
      if (!result && backendUnavailable) {
        session.terminalRecoveryInstance.markReattachInterrupted()
        await abandonPendingSerializer()
        session.settlePaneAttachAttempt('failed')
        return NOT_REOPENED
      }
      if (!result && paneOwnerChanged) {
        await abandonPendingSerializer()
        armPaneOwnerRetry(session, outputCallbacks.generation, retryHeldPane, coldRestoreStartup)
        session.settlePaneAttachAttempt('failed')
        return NOT_REOPENED
      }
      if (!result && paneOwnerUnverified) {
        armPaneOwnerRetry(session, outputCallbacks.generation, retryHeldPane, coldRestoreStartup)
        await abandonPendingSerializer()
        session.settlePaneAttachAttempt('failed')
        return NOT_REOPENED
      }
      if (!result && paneNotLive) {
        await abandonPendingSerializer()
        if (!isCurrentReattach()) {
          return NOT_REOPENED
        }
        if (!session.deps.isVisibleRef.current) {
          startMainPaneOnFirstView(session, () => void startFreshInstead())
          return NOT_REOPENED
        }
        if (options.startIfGone) {
          session.mainStartAttach = null
        } else if (options.afterMainStart) {
          // Main started this terminal and it already ended; an exited status draws its own overlay.
          if (
            useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]?.status !==
            'exited'
          ) {
            showPaneTerminalEnded(session)
          }
          return NOT_REOPENED
        }
        // Why the binding stays: main's start reuses its id, which carries the terminal's history.
        return startFreshInstead()
      }
      if (!result && expiredReattachError) {
        await abandonPendingSerializer()
        if (!isCurrentReattach()) {
          return NOT_REOPENED
        }
        session.clearExitedPanePtyLayoutBinding(deferredReattachSessionId)
        session.deps.clearTabPtyId(session.deps.tabId, deferredReattachSessionId)
        return startFreshInstead()
      }
      session.transport.earlyPaste?.shellStarted(
        session.transport.getPtyId() ?? deferredReattachSessionId,
        options.afterMainStart
      )
      const accepted = await session.handleReattachResult(
        result,
        deferredReattachSessionId,
        coldRestoreStartup,
        outputCallbacks.generation,
        outputCallbacks.launchContext
      )
      if (accepted && isCurrentReattach()) {
        writeStartupCwdFallbackNotice(session, result)
      }
      session.reattachDeferral.finish(accepted, outputCallbacks.generation)
      await pendingSerializer.settle(accepted, result)
      return {
        reopened: accepted,
        agentResumed: accepted && resumedAgent(deferredReattachSessionId, result)
      }
    })
    .catch(async (err): Promise<HeldPaneReopenOutcome> => {
      if (isCurrentReattach() && isBackendUnavailableError(err)) {
        session.terminalRecoveryInstance.markReattachInterrupted()
        session.settlePaneAttachAttempt('failed')
        await abandonPendingSerializer()
        return NOT_REOPENED
      }
      await abandonPendingSerializer()
      const message = errorMessage(err)
      if (!isCurrentReattach()) {
        return NOT_REOPENED
      }
      if (
        message.includes(PANE_OWNER_UNVERIFIED_ERROR) ||
        message.includes(PANE_OWNER_CHANGED_ERROR) ||
        findDataAccountRefusal(message)
      ) {
        outputCallbacks.callbacks.onError(message)
        armPaneOwnerRetry(session, outputCallbacks.generation, retryHeldPane, coldRestoreStartup)
        session.settlePaneAttachAttempt('failed')
        return NOT_REOPENED
      }
      warnTerminalLifecycleAnomaly('restored PTY reattach threw', {
        tabId: session.deps.tabId,
        worktreeId: session.deps.worktreeId,
        leafId: session.deps.restoredLeafId ?? session.pane.leafId,
        paneId: session.pane.id,
        ptyId: deferredReattachSessionId,
        reason: message
      })
      session.reportError(message)
      session.clearExitedPanePtyLayoutBinding(deferredReattachSessionId)
      session.deps.clearTabPtyId(session.deps.tabId, deferredReattachSessionId)
      return startFreshInstead()
    })
  void outcome.finally(() => {
    if (session.mainStartAttach === mainStartAttach) {
      session.mainStartAttach = null
    }
  })
  // Main clears the gone terminal's binding before this reattach's fresh start.

  holdInPlaceResumeUntilSettled(session, coldRestoreStartup, outcome)

  return outcome
}
