import { isCurrentPtyExit, ptyOwnership } from './ownership-state'
import { wslBridgePtyPresence } from '../../../agent-hooks/wsl-relay/wsl-bridge-pty-presence'
import {
  localBackgroundStreamUnsub,
  localDataUnsub,
  localExitUnsub,
  localWriteUnavailableUnsub,
  setLocalBackgroundStreamUnsub,
  setLocalDataUnsub,
  setLocalExitUnsub,
  setLocalWriteUnavailableUnsub
} from './listener-lifecycle'
import { registeredPtyProviders } from './registry'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { clearProviderPtyState } from './state-cleanup'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { providerSnapshotRequiredPtys, visibleRendererPtys } from '../delivery/visibility-state'
import { getLocalPtyBackendId } from '../../../../shared/terminal/pty/lifecycle/pty-backend-id'
import {
  markPtyEscapeBoundaryUnknown,
  clearPtyEscapeBoundary
} from '../delivery/pty-escape-boundary'
import { discardPendingPtyDataAcrossGap } from '../delivery/accept'
import { invalidateHiddenRendererPtyTail } from '../delivery/hidden-transition'
import { releaseWithheldHiddenDropMarker } from '../delivery/pty-hidden-delivery-gate'
import type { PtyIpcSession } from '../session'
import { publishPtyEndpointLoss } from '../../../runtime/terminal/pty-endpoint-loss-signal'
import { windowHearsPty } from '../../../runtime/client/events/window-relay-guard'

function subscribeProviders(
  subscribe: (provider: IPtyProvider) => (() => void) | undefined
): () => void {
  const unsubscribes = registeredPtyProviders().flatMap(({ provider }) => subscribe(provider) ?? [])
  return () => {
    for (const unsubscribe of unsubscribes) {
      unsubscribe()
    }
  }
}

export function bindProviderListeners(session: PtyIpcSession): void {
  localDataUnsub?.()
  localExitUnsub?.()
  localBackgroundStreamUnsub?.()
  localWriteUnavailableUnsub?.()

  // Daemon death invalidates every session; notify background panes too so they can remount (STA-2373).
  setLocalWriteUnavailableUnsub(
    subscribeProviders((provider) =>
      provider.onWriteUnavailable?.((payload) => {
        // Before the window check: a headless host has no window, only remote streams.
        if (getLocalPtyBackendId(payload.id) === 'rex') {
          // The replacement snapshot covers queued bytes. Do not paint the old
          // queue after reattachment or retain its partial escape state.
          session.deletePendingPtyData(payload.id)
          session.pendingOverflowMarkedPtys.delete(payload.id)
          session.producerFlowControl.release(payload.id)
          clearPtyEscapeBoundary(payload.id)
          invalidateHiddenRendererPtyTail(session, payload.id)
          session.runtime?.notePtyDataGap(payload.id)
        }
        publishPtyEndpointLoss(payload.id)
        session.runtime?.notePtyEndpointLoss(payload.id, payload.lostConnection)
        if (
          !session.mainWindow ||
          session.mainWindow.isDestroyed() ||
          (typeof session.mainWindow.webContents.isDestroyed === 'function' &&
            session.mainWindow.webContents.isDestroyed()) ||
          !windowHearsPty(payload.id)
        ) {
          return
        }
        session.mainWindow.webContents.send('pty:writeUnavailable', { id: payload.id })
      })
    )
  )

  // Apply thinning facts in stream order; gaps require snapshot restore and change transient-scan authority.
  setLocalBackgroundStreamUnsub(
    subscribeProviders((provider) =>
      provider.onBackgroundStreamEvent?.((payload) => {
        if (payload.kind === 'backgroundMarker') {
          session.runtime?.setPtyTransientFactDelegation(
            payload.id,
            payload.background,
            payload.scanSeedAnsi,
            payload.mode2031PendingSubscribe
          )
          return
        }
        if (payload.kind === 'dataGap') {
          providerSnapshotRequiredPtys.add(payload.id)
          // The kept tail may start inside an escape whose head the provider dropped.
          markPtyEscapeBoundaryUnknown(payload.id)
          discardPendingPtyDataAcrossGap(session, payload.id)
          releaseWithheldHiddenDropMarker(payload.id)
          session.runtime?.notePtyDataGap(payload.id, payload.sequenceChars ?? payload.droppedChars)
          session.sendModelRestoreNeededMarker(
            payload.id,
            'hidden-drop',
            session.runtime?.getPtyOutputSequence(payload.id)
          )
          return
        }
        session.runtime?.emitDaemonPtyTransientFact(payload.id, payload.fact)
      })
    )
  )

  // Feed the runtime unless the emitting provider already did via configure().
  setLocalDataUnsub(
    subscribeProviders((provider) =>
      provider.onData((payload) => {
        const rawLength = payload.sequenceChars ?? payload.data.length
        const outputSeq = payload.runtimeFed
          ? session.runtime?.getPtyOutputSequence(payload.id)
          : session.runtime?.onPtyData(
              payload.id,
              payload.data,
              Date.now(),
              rawLength,
              payload.transformed
            )
        session.acceptPtyDataForRenderer(payload, outputSeq)
      })
    )
  )
  setLocalExitUnsub(
    subscribeProviders((provider) =>
      provider.onExit((payload) => {
        if (!isCurrentPtyExit(payload)) {
          return
        }
        // Its distro's hook relay may idle out once no bridge terminal remains.
        const wasWslBridgePty = wslBridgePtyPresence.noteExited(payload.id)
        const syntheticExit = session.consumeSyntheticKillExit(payload.id, payload.incarnationId)
        // Daemon restart replaces processes while their panes survive.
        const settleRestartStop = payload.replacedByRestart
          ? session.runtime?.intentionalPtyStops?.mark(
              payload.id,
              'replaced',
              payload.incarnationId ?? null
            )
          : undefined
        try {
          // Flush any withheld hidden-drop marker before teardown wipes drop memory so kept panes still restore final output.
          if (!syntheticExit) {
            invalidateHiddenRendererPtyTail(session, payload.id)
          }
          if (!payload.runtimeFed) {
            const viewShown = ORCA_LAYOUT_OWNER_IS_MAIN && visibleRendererPtys.has(payload.id)
            clearProviderPtyState(payload.id, { exitProven: true })
            ptyOwnership.delete(payload.id)
            if (syntheticExit) {
              session.runtime?.markPtyStopRequested(payload.id)
            }
            session.runtime?.onPtyExit(payload.id, payload.code, payload.incarnationId, {
              providerExitObserved: true,
              ...(viewShown ? { viewShown } : {}),
              ...(payload.cause ? { cause: payload.cause } : {}),
              ...(payload.hostLost ? { hostLost: true } : {})
            })
          }
          // Control replies may overtake stream data; physical exit must still retire late output.
          if (syntheticExit) {
            return
          }
          // Exit cause belongs to runtime records; forward non-WSL host loss so mounted panes arm reveal recovery without auto-booting stopped WSL distros.
          session.sendPtyExitToRenderer({
            id: payload.id,
            code: payload.code,
            ...(payload.incarnationId ? { incarnationId: payload.incarnationId } : {}),
            ...(payload.hostLost && !wasWslBridgePty ? { hostLost: true } : {})
          })
        } finally {
          settleRestartStop?.(true)
        }
      })
    )
  )
}
