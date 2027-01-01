import { isCurrentPtyExit, ptyOwnership } from '../../../providers/pty/ownership-state'
import { wslLocalPtyPresence } from '../../../agent-hooks/wsl-relay/wsl-local-pty-presence'
import {
  localBackgroundStreamUnsub,
  localDataUnsub,
  localExitUnsub,
  localWriteUnavailableUnsub,
  setLocalBackgroundStreamUnsub,
  setLocalDataUnsub,
  setLocalExitUnsub,
  setLocalWriteUnavailableUnsub
} from '../../../providers/pty/local-provider-listeners'
import { localProvider } from '../../../providers/pty/registry'
import { clearProviderPtyState } from './state-cleanup'
import {
  providerSnapshotRequiredPtys,
  visibleRendererPtys
} from '../../../pty/delivery/visibility-state'
import { markPtyEscapeBoundaryUnknown } from '../../../pty/delivery/pty-escape-boundary'
import { discardPendingPtyDataAcrossGap } from '../delivery/accept'
import { invalidateHiddenRendererPtyTail } from '../delivery/hidden-transition'
import { releaseWithheldHiddenDropMarker } from '../../../pty/delivery/pty-hidden-delivery-gate'
import type { PtyIpcSession } from '../session'
import { publishPtyEndpointLoss } from '../../../runtime/terminal/pty-endpoint-loss-signal'
import { windowHearsPty } from '../../../runtime/client/events/window-relay-guard'

export function bindProviderListeners(session: PtyIpcSession): void {
  localDataUnsub?.()
  localExitUnsub?.()
  localBackgroundStreamUnsub?.()
  localWriteUnavailableUnsub?.()

  // Daemon death invalidates every session; notify background panes too so they can remount (STA-2373).
  setLocalWriteUnavailableUnsub(
    localProvider.onWriteUnavailable?.((payload) => {
      // The endpoint outlives closed input; loss would remount every viewer onto the same dead input.
      if (!payload.inputClosed) {
        // Before the window check: a headless host has no window, only remote streams.
        publishPtyEndpointLoss(payload.id)
        session.runtime?.parts.recovery.notePtyEndpointLoss(payload.id, payload.lostConnection)
      }
      const slot = session.ptyWindowHolders.resolveLiveSlot(payload.id)
      if (!slot || !windowHearsPty(payload.id)) {
        return
      }
      slot.webContents.send('pty:writeUnavailable', {
        id: payload.id,
        inputClosed: payload.inputClosed
      })
    }) ?? null
  )

  // Apply thinning facts in stream order; gaps require snapshot restore and change transient-scan authority.
  setLocalBackgroundStreamUnsub(
    localProvider.onBackgroundStreamEvent?.((payload) => {
      if (payload.kind === 'backgroundMarker') {
        session.runtime?.parts.ingestion.setPtyTransientFactDelegation(
          payload.id,
          payload.background,
          payload.scanSeedAnsi,
          payload.mode2031PendingSubscribe
        )
        return
      }
      if (payload.kind === 'attachScreen') {
        const screens = session.runtime?.parts.screens
        if (screens && !screens.headlessTerminals.has(payload.id)) {
          screens.headlessRetention.attachScreens.set(payload.id, payload.screen)
        }
        return
      }
      if (payload.kind === 'dataGap') {
        providerSnapshotRequiredPtys.add(payload.id)
        // The kept tail may start inside an escape whose head the provider dropped.
        markPtyEscapeBoundaryUnknown(payload.id)
        discardPendingPtyDataAcrossGap(session, payload.id)
        releaseWithheldHiddenDropMarker(payload.id)
        session.runtime?.parts.ingestion.notePtyDataGap(
          payload.id,
          payload.sequenceChars ?? payload.droppedChars
        )
        session.sendModelRestoreNeededMarker(
          payload.id,
          'hidden-drop',
          session.runtime?.parts.output.getPtyOutputSequence(payload.id)
        )
        return
      }
      session.runtime?.parts.ingestion.emitDaemonPtyTransientFact(payload.id, payload.fact)
    }) ?? null
  )

  // Feed the runtime unless the emitting provider already did via configure().
  setLocalDataUnsub(
    localProvider.onData((payload) => {
      const rawLength = payload.sequenceChars ?? payload.data.length
      const outputSeq = payload.runtimeFed
        ? session.runtime?.parts.output.getPtyOutputSequence(payload.id)
        : session.runtime?.parts.ingestion.onPtyData(
            payload.id,
            payload.data,
            Date.now(),
            rawLength,
            payload.transformed,
            payload.consumedColorQuery
          )
      session.acceptPtyDataForRenderer(payload, outputSeq)
    })
  )
  setLocalExitUnsub(
    localProvider.onExit((payload) => {
      if (!isCurrentPtyExit(payload)) {
        return
      }
      // A resize or write that beat a start to the daemon: that start's own reply says if it lives.
      if (
        payload.hostLost &&
        !payload.incarnationId &&
        session.runtime?.parts.registry.isPtyRegistrationPending(payload.id)
      ) {
        return
      }
      // Its distro's hook relay may idle out once no bridge terminal remains.
      const wasWslBridgePty = wslLocalPtyPresence.noteExited(payload.id)
      const hostCrashed = payload.hostLost && !payload.hostStopping && !wasWslBridgePty
      const syntheticExit = session.consumeSyntheticKillExit(payload.id, payload.incarnationId)
      // Daemon restart replaces processes while their panes survive.
      const settleRestartStop = payload.replacedByRestart
        ? session.runtime?.parts.records.intentionalPtyStops.mark(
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
          const viewShown = visibleRendererPtys.has(payload.id)
          clearProviderPtyState(payload.id, { exitProven: true })
          ptyOwnership.delete(payload.id)
          if (syntheticExit) {
            session.runtime?.parts.ptyHost.markPtyStopRequested(payload.id)
          }
          session.runtime?.parts.exits.onPtyExit(payload.id, payload.code, payload.incarnationId, {
            providerExitObserved: true,
            ...(viewShown ? { viewShown } : {}),
            ...(payload.cause ? { cause: payload.cause } : {}),
            ...(payload.hostLost ? { hostLost: true } : {}),
            ...(hostCrashed ? { hostCrashed: true } : {})
          })
        }
        // Control replies may overtake stream data; physical exit must still retire late output.
        if (syntheticExit) {
          return
        }
        // Exit cause belongs to runtime records; forward host loss so mounted panes arm reveal recovery, but not into a stopped WSL distro or a host going down.
        session.sendPtyExitToRenderer({
          id: payload.id,
          code: payload.code,
          ...(payload.incarnationId ? { incarnationId: payload.incarnationId } : {}),
          ...(hostCrashed ? { hostLost: true } : {}),
          ...(payload.hostStopping ? { hostStopping: true } : {})
        })
      } finally {
        settleRestartStop?.(true)
      }
    })
  )
}
