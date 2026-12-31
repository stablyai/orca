import {
  applyTerminalLaunchResult,
  captureTerminalLaunchContext,
  type TerminalLaunchContext,
  type TerminalLaunchResultPolicySession
} from '../startup/terminal-launch-result-policy'
import type { ColdRestoreAgentResumeStartup } from '../startup/fresh-spawn-types'
import type { TerminalAttachmentLaunchResult } from '#shared/terminal/pty/lifecycle/terminal-attachment-launch-result'
import { withdrawStartRetry } from '../../render-health/recovery/manual-recovery-offer'
import { isPaneOwnerRefusal } from '../host-ownership/pane-owner-recovery'
import { findDataAccountRefusal } from '#shared/agent-launch/environment/managed-data-account-resume'
import type { SpawnDeferralReason } from '#shared/terminal/pty/admission/spawn-admission-contract'
import {
  createTerminalStartupTiming,
  type TerminalStartupTiming
} from '../../diagnostics/startup/terminal-startup-timing'
import type {
  PtyReplayDataMeta,
  PtyTransportRecoveryState,
  PtyCallbacks
} from '../../pty-transport/pty-transport-types'
import type { PtyDataMeta } from '../../pty-transport/delivery/pty-dispatcher'
import type { PtyPaneStartup } from '../startup/pty-pane-startup'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase, PanePtyIdentity } from '../pane-session-field-groups'

export type TransportOutputCallbacks = {
  captureTransportOutputCallbacks: (
    onError: (message: string) => void,
    startup: PtyPaneStartup,
    savedStartup?: ColdRestoreAgentResumeStartup | PtyPaneStartup
  ) => {
    generation: number
    launchContext: TerminalLaunchContext
    callbacks: Required<Omit<PtyCallbacks, 'onStatus' | 'onExit'>>
  }
  startupTiming?: TerminalStartupTiming
}

export type TransportOutputCallbacksSession = PaneSessionBase &
  TransportOutputCallbacks &
  TerminalLaunchResultPolicySession &
  PanePtyIdentity &
  Pick<
    ConnectPanePtySession,
    | 'runtimeEnvironmentId'
    | 'pendingHiddenSnapshotFit'
    | 'pendingReattachFit'
    | 'transportStreamGeneration'
    | 'createProcessExitState'
    | 'currentProcessExitState'
    | 'reattachDeferral'
    | 'predictiveEcho'
    | 'reportRemoteRendererSerializerReady'
    | 'syncHiddenRendererPtyDelivery'
    | 'catchUpMode2031'
    | 'restoreMode2031Subscription'
    | 'markHiddenOutputRestoreNeeded'
    | 'dataCallback'
    | 'replayDataCallback'
    | 'requestRecoveryForUndeliverableInput'
    | 'handleRemoteOutputPauseChanged'
    | 'handleRemotePausedOutputDropped'
    | 'revokeHiddenGraphicsAfterGap'
    | 'pendingSpawnDeferral'
  >

export function bindCaptureTransportOutputCallbacks(
  session: TransportOutputCallbacksSession
): void {
  const ownerErrors = new Set<string>()
  // A local retry ends with its stream generation; a paired one lasts until its account lets the pane connect.
  const endPairedStartRetry = (): void => {
    if (session.runtimeEnvironmentId) {
      session.transport.retryPaneOwner = undefined
    }
  }
  session.captureTransportOutputCallbacks = (
    onError: (message: string) => void,
    startup: PtyPaneStartup,
    savedStartup: ColdRestoreAgentResumeStartup | PtyPaneStartup = session.paneStartup
  ) => {
    const launchContext = captureTerminalLaunchContext(session, savedStartup)
    withdrawStartRetry(session.deps.tabId)
    // New stream generations drop old replay fit continuations and release live-data waiters.
    session.pendingHiddenSnapshotFit?.cancel()
    session.pendingHiddenSnapshotFit = null
    session.pendingReattachFit?.cancel()
    session.pendingReattachFit = null
    const generation = (session.transportStreamGeneration += 1)
    const processExitState = session.createProcessExitState(startup)
    session.currentProcessExitState = processExitState
    const isCurrent = (): boolean =>
      !session.disposed &&
      generation === session.transportStreamGeneration &&
      // Queued stale callbacks cannot mutate a successor reusing the numeric pane slot.
      session.deps.paneTransportsRef.current.get(session.pane.id) === session.transport
    session.startupTiming?.finish('replaced')
    session.startupTiming = createTerminalStartupTiming({
      paneKey: session.cacheKey,
      generation,
      getPtyId: () => session.transport.getPtyId(),
      isCurrent,
      isForeground: () => session.deps.isVisibleRef.current,
      onRender: (callback) => session.pane.terminal.onRender(callback)
    })
    return {
      generation,
      launchContext,
      callbacks: {
        onLaunchResult: (result: TerminalAttachmentLaunchResult): void => {
          if (
            isCurrent() &&
            (!session.remotePtyIncarnationId ||
              session.remotePtyIncarnationId === result.incarnationId)
          ) {
            session.remotePtyIncarnationId = result.incarnationId
            session.noteBoundProcessIncarnation(result.incarnationId)
            applyTerminalLaunchResult(session, result, launchContext, 'observer')
          }
        },
        onReattachDetermined: (replayEnd?: Promise<void>): void => {
          if (isCurrent() && session.reattachDeferral.beginIfUnowned(generation)) {
            void replayEnd?.then(() =>
              session.reattachDeferral.finish(session.transport.getPtyId() !== null, generation)
            )
          }
        },
        onConnect: (): void => {
          if (isCurrent()) {
            endPairedStartRetry()
            session.predictiveEcho?.reset()
            for (const message of ownerErrors) {
              session.deps.onPtyErrorClearedRef?.current?.(session.pane.id, message)
            }
            ownerErrors.clear()
            session.deps.onPaneStartedRef?.current?.(session.pane.id)
            session.startupTiming?.mark('connected')
            session.reportRemoteRendererSerializerReady()
            // Re-derive the pause bit after a rebind; visibility can change while no PTY is bound.
            session.syncHiddenRendererPtyDelivery()
            session.catchUpMode2031()
          }
        },
        onStreamRecovered: (): void => {
          if (isCurrent()) {
            session.predictiveEcho?.reset()
            session.markHiddenOutputRestoreNeeded()
          }
        },
        onDisconnect: (): void => {
          if (isCurrent()) {
            session.predictiveEcho?.reset()
          }
        },
        onData: (data: string, meta?: PtyDataMeta): void => {
          if (isCurrent()) {
            const sentText = meta?.coveredOutput ?? data
            if (sentText.length > 0) {
              session.startupTiming?.mark('liveData')
            }
            processExitState.detector?.observe(sentText)
            processExitState.wslDistroNotFound?.observe(sentText)
            session.dataCallback(data, meta, generation)
          }
        },
        onReplayData: (data: string, meta?: PtyReplayDataMeta): void => {
          if (isCurrent()) {
            session.predictiveEcho?.reset()
            session.replayDataCallback(data, meta, generation)
          }
        },
        onError: (message: string): void => {
          if (isCurrent()) {
            for (const line of message.split('\n')) {
              if (isPaneOwnerRefusal(line)) {
                ownerErrors.add(line)
                if (!findDataAccountRefusal(line)) {
                  // The transport recovers this one itself.
                  endPairedStartRetry()
                }
              }
            }
            session.startupTiming?.finish('error')
            onError(message)
          }
        },
        onErrorCleared: (message: string): void => {
          if (isCurrent()) {
            session.deps.onPtyErrorClearedRef?.current?.(session.pane.id, message)
          }
        },
        onWriteUnavailable: (inputClosed): void => {
          if (isCurrent()) {
            session.predictiveEcho?.reset()
            const ptyId = session.transport.getPtyId()
            if (inputClosed && ptyId) {
              session.deps.onPaneProcessDied?.({
                paneId: session.pane.id,
                reason: 'input-closed',
                startup: null,
                ptyId
              })
              return
            }
            session.requestRecoveryForUndeliverableInput(true)
          }
        },
        onRecoveryStateChange: (state: PtyTransportRecoveryState): void => {
          if (isCurrent()) {
            if (state.phase !== 'connected') {
              session.predictiveEcho?.reset()
            }
            // Why: cached pixels remain visible while detached; expose transport truth for diagnostics and recovery UI.
            session.pane.container.dataset.ptyRecoveryState = state.phase
            session.deps.onPtyRecoveryStateRef?.current?.(session.pane.id, state)
          }
        },
        onOutputPauseChanged: (
          paused: boolean,
          supported: boolean,
          dropsReported?: boolean
        ): void => {
          if (isCurrent()) {
            session.handleRemoteOutputPauseChanged(paused, supported, dropsReported === true)
          }
        },
        onPausedOutputDropped: (): void => {
          if (isCurrent()) {
            session.handleRemotePausedOutputDropped()
          }
        },
        onOutputGapRecovered: (): void => {
          const ptyId = session.transport.getPtyId()
          if (ptyId && isCurrent()) {
            session.predictiveEcho?.reset()
            session.revokeHiddenGraphicsAfterGap(ptyId)
          }
        },
        onMode2031Subscribed: (): void => {
          if (isCurrent()) {
            session.restoreMode2031Subscription()
          }
        },
        onSpawnDeferred: (reason: SpawnDeferralReason): void => {
          if (isCurrent()) {
            session.pendingSpawnDeferral = reason
          }
        }
      }
    }
  }
}
