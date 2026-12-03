import { resetHiddenRendererPtyDeliveryDebugCounters } from './pty-hidden-delivery-gate'
import {
  setReadPtyRendererDeliveryDebugSnapshot,
  setResetPtyRendererDeliveryDebugSnapshot,
  setResetRendererDeliveryAccountingForLifecycleReset,
  setClearRendererDispatcherReadyWatchdog
} from './debug'
import {
  setInvalidatePendingPtyDrainPolicy,
  setInvalidatePendingPtyDrainPriority
} from './visibility-state'
import { setClearBackgroundedDeliverySyncForPty } from '../provider/listener-lifecycle'
import {
  applyCumulativeAck,
  canSendPtyDataToRenderer,
  clearDeliveryResyncProbe,
  clearPendingPtyData,
  deletePendingPtyData,
  getRendererInFlightCharsForPty,
  schedulePendingDataAfterCreditReport,
  setPendingPtyData,
  writeOffLostRendererDelivery
} from './accounting'
import {
  readCurrentPtyRendererDeliveryDebugSnapshot,
  seedPtyRendererDeliveryPeaksFromCurrentState
} from './debug-snapshot'
import {
  armDispatcherReadyWatchdog,
  clearDispatcherReadyWatchdog,
  flushPendingData,
  invalidatePendingPtyDrainClassification,
  schedulePendingDataFlush
} from './flush'
import { sendModelRestoreNeededMarker, sendPtyDataToRenderer } from './payload'
import {
  resyncBackgroundedDeliveriesAfterGateReset,
  syncPtyBackgroundedDelivery,
  updateProducerFlowControl
} from './producer-sync'
import { acceptPtyDataForRenderer, rendererPtyIsKnownHidden } from './accept'
import {
  consumeSyntheticKillExit,
  rememberRetiredRejectedPty,
  rememberSyntheticKillExit,
  sendPtyExitToRenderer,
  sendPtySpawnedToRenderer
} from './exit'
import {
  transitionHiddenRendererPtyDeliveryState,
  transitionSpawnHiddenRendererPtyDeliveryState
} from './hidden-transition'
import { requestSerializedBuffer } from '../ipc/serialize-buffer'
import { shutdownProviderAndDetectExit } from '../provider/shutdown-detect'
import {
  handleWindowSlotDestroyed,
  movePtyToWindow,
  resetWindowDeliveryForLifecycleReset,
  resetWindowDeliveryGateState
} from './lifecycle-reset'
import { setActivePtyWindowHolderBridges } from './pty-window-holder'
import type { PtyIpcSession } from '../session'

export function wirePtyIpcSession(session: PtyIpcSession): void {
  session.canSendPtyDataToRenderer = (id, options, slot) =>
    canSendPtyDataToRenderer(session, id, options, slot)
  session.schedulePendingDataFlush = (delayMs) => schedulePendingDataFlush(session, delayMs)
  session.flushPendingData = () => flushPendingData(session)
  session.sendPtyDataToRenderer = (id, payload, slot) =>
    sendPtyDataToRenderer(session, id, payload, slot)
  session.sendModelRestoreNeededMarker = (id, reason, markerSeq) =>
    sendModelRestoreNeededMarker(session, id, reason, markerSeq)
  session.updateProducerFlowControl = (id) => updateProducerFlowControl(session, id)
  session.applyCumulativeAck = (id, processedChars, slot) =>
    applyCumulativeAck(session, id, processedChars, slot)
  session.readCurrentPtyRendererDeliveryDebugSnapshot = () =>
    readCurrentPtyRendererDeliveryDebugSnapshot(session)
  session.clearDeliveryResyncProbe = (slot) => clearDeliveryResyncProbe(session, slot)
  session.clearPendingPtyData = () => clearPendingPtyData(session)
  session.deletePendingPtyData = (id) => deletePendingPtyData(session, id)
  session.setPendingPtyData = (id, pending) => setPendingPtyData(session, id, pending)
  session.clearDispatcherReadyWatchdog = (slot) => clearDispatcherReadyWatchdog(session, slot)
  session.armDispatcherReadyWatchdog = (slot) => armDispatcherReadyWatchdog(session, slot)
  session.acceptPtyDataForRenderer = (payload, outputSeq) =>
    acceptPtyDataForRenderer(session, payload, outputSeq)
  session.sendPtyExitToRenderer = (payload) => sendPtyExitToRenderer(session, payload)
  session.sendPtySpawnedToRenderer = (id) => sendPtySpawnedToRenderer(session, id)
  session.requestSerializedBuffer = (ptyId, opts) => requestSerializedBuffer(session, ptyId, opts)
  session.shutdownProviderAndDetectExit = (provider, id, opts) =>
    shutdownProviderAndDetectExit(provider, id, opts)
  session.rememberSyntheticKillExit = (id, incarnationId) =>
    rememberSyntheticKillExit(session, id, incarnationId)
  session.rememberRetiredRejectedPty = (id) => rememberRetiredRejectedPty(session, id)
  session.consumeSyntheticKillExit = (id, incarnationId) =>
    consumeSyntheticKillExit(session, id, incarnationId)
  session.syncPtyBackgroundedDelivery = (id, caller) =>
    syncPtyBackgroundedDelivery(session, id, caller)
  session.resyncBackgroundedDeliveriesAfterGateReset = () =>
    resyncBackgroundedDeliveriesAfterGateReset(session)
  session.transitionHiddenRendererPtyDeliveryState = (id, hidden) =>
    transitionHiddenRendererPtyDeliveryState(session, id, hidden)
  session.transitionSpawnHiddenRendererPtyDeliveryState = (id, hidden) =>
    transitionSpawnHiddenRendererPtyDeliveryState(session, id, hidden)
  session.rendererPtyIsKnownHidden = rendererPtyIsKnownHidden
  session.schedulePendingDataAfterCreditReport = (creditedAny) =>
    schedulePendingDataAfterCreditReport(session, creditedAny)
  session.writeOffLostRendererDelivery = (slot, report) =>
    writeOffLostRendererDelivery(session, slot, report)
  session.getRendererInFlightCharsForPty = (id, slot) =>
    getRendererInFlightCharsForPty(session, id, slot)
  session.movePtyToWindow = (ptyId, targetWindow) => movePtyToWindow(session, ptyId, targetWindow)

  session.ptyWindowHolders.setLifecycleCallbacks({
    onLifecycleReset: (slot) => resetWindowDeliveryForLifecycleReset(session, slot),
    onGateReset: (slot) => resetWindowDeliveryGateState(session, slot),
    onDestroyed: (slot) => handleWindowSlotDestroyed(session, slot)
  })
  const defaultSlot = session.ptyWindowHolders.getDefaultSlot()
  if (defaultSlot && !defaultSlot.dispatcherReady) {
    session.armDispatcherReadyWatchdog(defaultSlot)
  }
  setActivePtyWindowHolderBridges({
    resolveHolderWindow: (ptyId) => session.ptyWindowHolders.resolveLiveWindow(ptyId),
    movePtyToWindow: (ptyId, targetWindow) => session.movePtyToWindow(ptyId, targetWindow),
    clearHolder: (ptyId) => session.ptyWindowHolders.clearHolder(ptyId),
    setDefaultWindow: (window) => {
      session.ptyWindowHolders.setDefaultWindow(window)
    },
    dispose: () => session.ptyWindowHolders.dispose()
  })

  setClearBackgroundedDeliverySyncForPty((id: string) => {
    session.backgroundedDeliverySyncByPty.delete(id)
  })
  if (session.runtime) {
    session.runtime.onRemoteTerminalViewPresenceChanged = (id) =>
      session.syncPtyBackgroundedDelivery(id, 'remote-view')
  }

  setReadPtyRendererDeliveryDebugSnapshot(session.readCurrentPtyRendererDeliveryDebugSnapshot)
  setResetPtyRendererDeliveryDebugSnapshot(() => {
    session.peakPendingChars = 0
    session.peakMaxPendingCharsByPty = 0
    session.peakRendererInFlightChars = 0
    session.peakMaxRendererInFlightCharsByPty = 0
    session.ackGatedFlushSkipCount = 0
    session.pendingDroppedChars = 0
    resetHiddenRendererPtyDeliveryDebugCounters()
    seedPtyRendererDeliveryPeaksFromCurrentState(session)
  })
  setResetRendererDeliveryAccountingForLifecycleReset(() => {
    // Replacement views restore from main's authoritative history, so dead-page pending delivery can be discarded.
    session.lastLifecycleResetClearedChars = session.rendererInFlightTotalChars
    session.rendererLifecycleResetCount += 1
    // Resume producers before discarding the dead page's pending bytes and credits.
    session.producerFlowControl.releaseAll()
    session.clearDeliveryResyncProbe()
    session.ptyWindowHolders.forEachSlot((slot) => {
      slot.deliveryResyncUnansweredWarnLogged = false
      slot.deliveryAccountingByPty.clear()
      slot.inFlightTotalChars = 0
      slot.dispatcherReady = false
      session.armDispatcherReadyWatchdog(slot)
    })
    session.rendererInFlightTotalChars = 0
    session.clearPendingPtyData()
    session.pendingOverflowMarkedPtys.clear()
    session.rendererDeliveryRestoreNeededPtys.clear()
  })
  // Re-registration must be able to cancel this closure's readiness watchdog.
  setClearRendererDispatcherReadyWatchdog(() => session.clearDispatcherReadyWatchdog())
  setInvalidatePendingPtyDrainPriority((id, schedule) =>
    invalidatePendingPtyDrainClassification(session, id, schedule)
  )
  setInvalidatePendingPtyDrainPolicy((id, schedule) =>
    invalidatePendingPtyDrainClassification(session, id, schedule)
  )
}
