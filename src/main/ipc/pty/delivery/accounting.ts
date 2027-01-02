import type {
  PtyDeliveryWriteOff,
  PtyRendererDeliveryStateReport
} from '#shared/terminal/pty/diagnostics/pty-renderer-delivery-health'
import { tryGetProviderForPty } from '../../../providers/pty/registry'
import { mainDeliveryBreadcrumbs } from '../../../pty/delivery/debug'
import {
  PTY_DELIVERY_RESYNC_TIMEOUT_MS,
  PTY_RENDERER_ACTIVE_PTY_IN_FLIGHT_RESERVE_CHARS,
  PTY_RENDERER_INTERACTIVE_RESERVE_CHARS,
  PTY_RENDERER_IN_FLIGHT_HIGH_WATER_CHARS,
  PTY_RENDERER_TOTAL_IN_FLIGHT_HIGH_WATER_CHARS
} from '../../../pty/delivery/constants'
import type { PtyIpcSession } from '../session'
import type { PendingPtyData } from '../../../pty/delivery/pty-pending-data-drain-contract'
import { isPtyWindowSlotLive, type PtyWindowDeliverySlot } from './pty-window-holder'
import { pendingPtyDataLength } from '../../../pty/delivery/pending-pty-chunks'

export function getRendererInFlightCharsForPty(
  session: PtyIpcSession,
  id: string,
  resolvedSlot?: PtyWindowDeliverySlot | null
): number {
  const slot = resolvedSlot !== undefined ? resolvedSlot : session.ptyWindowHolders.resolveSlot(id)
  const accounting = slot?.deliveryAccountingByPty.get(id)
  return accounting ? accounting.sentChars - accounting.ackedChars : 0
}

export function recordPtyRendererDeliveryPressure(
  session: PtyIpcSession,
  id: string,
  resolvedSlot?: PtyWindowDeliverySlot | null
): void {
  session.peakPendingChars = Math.max(
    session.peakPendingChars,
    session.pendingData.totalPendingChars
  )
  const pendingForPty = session.pendingData.get(id)
  session.peakMaxPendingCharsByPty = Math.max(
    session.peakMaxPendingCharsByPty,
    pendingForPty ? pendingPtyDataLength(pendingForPty) : 0
  )
  session.peakRendererInFlightChars = Math.max(
    session.peakRendererInFlightChars,
    session.rendererInFlightTotalChars
  )
  session.peakMaxRendererInFlightCharsByPty = Math.max(
    session.peakMaxRendererInFlightCharsByPty,
    getRendererInFlightCharsForPty(session, id, resolvedSlot)
  )
}

export function setPendingPtyData(
  session: PtyIpcSession,
  id: string,
  pending: PendingPtyData
): void {
  session.pendingData.set(id, pending)
  recordPtyRendererDeliveryPressure(session, id)
}

export function deletePendingPtyData(session: PtyIpcSession, id: string): void {
  session.pendingData.delete(id)
}

export function clearPendingPtyData(session: PtyIpcSession): void {
  session.pendingData.clear()
}

export function canSendPtyDataToRenderer(
  session: PtyIpcSession,
  id: string,
  options: { interactive?: boolean } = {},
  resolvedSlot?: PtyWindowDeliverySlot | null
): boolean {
  const slot =
    resolvedSlot !== undefined ? resolvedSlot : session.ptyWindowHolders.resolveLiveSlot(id)
  if (!slot) {
    return false
  }
  const totalLimit =
    PTY_RENDERER_TOTAL_IN_FLIGHT_HIGH_WATER_CHARS +
    (options.interactive === true ? PTY_RENDERER_INTERACTIVE_RESERVE_CHARS : 0)
  // Reserve extra credit per PTY so one active pane stays responsive without enabling every background pane to burst.
  const ptyLimit =
    PTY_RENDERER_IN_FLIGHT_HIGH_WATER_CHARS +
    (options.interactive === true ? PTY_RENDERER_ACTIVE_PTY_IN_FLIGHT_RESERVE_CHARS : 0)
  return (
    getRendererInFlightCharsForPty(session, id, slot) < ptyLimit &&
    slot.inFlightTotalChars < totalLimit
  )
}

export function applyCumulativeAck(
  session: PtyIpcSession,
  id: string,
  processedChars: number,
  resolvedSlot?: PtyWindowDeliverySlot | null
): number {
  const slot = resolvedSlot !== undefined ? resolvedSlot : session.ptyWindowHolders.resolveSlot(id)
  const accounting = slot?.deliveryAccountingByPty.get(id)
  if (!slot || !accounting) {
    return 0
  }
  // Clamped to sentChars so a corrupt payload cannot drive in-flight negative.
  const nextAckedChars = Math.min(
    accounting.sentChars,
    Math.max(accounting.ackedChars, processedChars)
  )
  const acknowledged = nextAckedChars - accounting.ackedChars
  accounting.ackedChars = nextAckedChars
  if (acknowledged > 0) {
    accounting.lastAckAtMs = Date.now()
  }
  slot.inFlightTotalChars = Math.max(0, slot.inFlightTotalChars - acknowledged)
  session.rendererInFlightTotalChars = Math.max(
    0,
    session.rendererInFlightTotalChars - acknowledged
  )
  return acknowledged
}

export function schedulePendingDataAfterCreditReport(
  session: PtyIpcSession,
  creditedAny: boolean
): void {
  if (creditedAny) {
    session.pendingData.reactivateBlocked()
  }
  if (session.pendingData.size > 0 && !session.flushTimer) {
    session.schedulePendingDataFlush(0)
  }
}

export function clearDeliveryResyncProbeForSlot(slot: PtyWindowDeliverySlot): void {
  slot.deliveryResyncOutstandingRequestId = null
  if (slot.deliveryResyncTimer) {
    clearTimeout(slot.deliveryResyncTimer)
    slot.deliveryResyncTimer = null
  }
}

export function clearDeliveryResyncProbe(
  session: PtyIpcSession,
  slot?: PtyWindowDeliverySlot | null
): void {
  if (slot) {
    clearDeliveryResyncProbeForSlot(slot)
    return
  }
  session.ptyWindowHolders.forEachSlot(clearDeliveryResyncProbeForSlot)
}

export function requestDeliveryResyncForGatedPty(
  session: PtyIpcSession,
  slot: PtyWindowDeliverySlot | null
): void {
  if (!isPtyWindowSlotLive(slot) || slot.deliveryResyncOutstandingRequestId !== null) {
    return
  }
  session.deliveryResyncRequestSerial += 1
  const requestId = session.deliveryResyncRequestSerial
  slot.deliveryResyncOutstandingRequestId = requestId
  slot.deliveryResyncTimer = setTimeout(() => {
    if (slot.deliveryResyncOutstandingRequestId !== requestId) {
      return
    }
    clearDeliveryResyncProbeForSlot(slot)
    // An unanswered probe does not justify resetting accounting; warn once per silent streak.
    if (slot.deliveryResyncUnansweredWarnLogged) {
      return
    }
    slot.deliveryResyncUnansweredWarnLogged = true
    console.warn('[pty] delivery resync probe unanswered — renderer IPC unresponsive', {
      msSinceLastAck:
        slot.lastAckReceivedAtMs === null ? null : Date.now() - slot.lastAckReceivedAtMs,
      ...session.readCurrentPtyRendererDeliveryDebugSnapshot()
    })
  }, PTY_DELIVERY_RESYNC_TIMEOUT_MS)
  slot.deliveryResyncTimer.unref?.()
  slot.webContents.send('pty:requestDeliveryResync', { requestId })
}

export function writeOffLostRendererDelivery(
  session: PtyIpcSession,
  slot: PtyWindowDeliverySlot,
  report: PtyRendererDeliveryStateReport
): PtyDeliveryWriteOff[] {
  const writtenOff: PtyDeliveryWriteOff[] = []
  for (const [id, accounting] of slot.deliveryAccountingByPty) {
    if (session.ptyWindowHolders.resolveSlot(id) !== slot) {
      continue
    }
    if (accounting.sentChars - accounting.ackedChars <= 0) {
      continue
    }
    const received = report.receivedCharsByPty?.[id]
    const receivedChars =
      typeof received === 'number' && Number.isFinite(received) ? Math.max(0, received) : 0
    // Unparsed renderer bytes still owe deferred ACKs; do not write off their debt.
    if (receivedChars > accounting.ackedChars) {
      continue
    }
    const acknowledged = applyCumulativeAck(session, id, accounting.sentChars, slot)
    if (acknowledged <= 0) {
      continue
    }
    tryGetProviderForPty(id)?.acknowledgeDataEvent(id, acknowledged)
    // The snapshot covers pre-marker pending bytes; flushing them would paint twice.
    const pending = session.pendingData.get(id)
    if (pending) {
      session.pendingDroppedChars += pendingPtyDataLength(pending)
      deletePendingPtyData(session, id)
      session.pendingOverflowMarkedPtys.delete(id)
      session.updateProducerFlowControl(id)
    }
    const markerSeq = session.runtime?.parts.output.getPtyOutputSequence(id)
    writtenOff.push({
      id,
      ...(typeof markerSeq === 'number' ? { markerSeq } : {}),
      writtenOffChars: acknowledged
    })
  }
  if (writtenOff.length > 0) {
    clearDeliveryResyncProbeForSlot(slot)
    slot.deliveryResyncUnansweredWarnLogged = false
    mainDeliveryBreadcrumbs.record('delivery-heal-writeoff', {
      writtenOffPtyCount: writtenOff.length,
      writtenOffChars: writtenOff.reduce((sum, { writtenOffChars }) => sum + writtenOffChars, 0)
    })
    console.warn('[pty] delivery heal: wrote off renderer-bound bytes lost in push channel', {
      rendererPtyDataListenerCount: report.rendererPtyDataListenerCount ?? null,
      msSinceLastAck:
        slot.lastAckReceivedAtMs === null ? null : Date.now() - slot.lastAckReceivedAtMs,
      writtenOffByPty: writtenOff.map(({ id, writtenOffChars }) => ({ id, writtenOffChars })),
      ...session.readCurrentPtyRendererDeliveryDebugSnapshot()
    })
  }
  return writtenOff
}

/** With no window left nothing is owed to a renderer; resume producers first, no later drain can. */
export function resetDeliveryWithoutWindow(session: PtyIpcSession): void {
  session.producerFlowControl.releaseAll()
  session.clearDeliveryResyncProbe()
  session.clearPendingPtyData()
  session.pendingOverflowMarkedPtys.clear()
  session.ptyWindowHolders.forEachSlot((slot) => {
    slot.deliveryAccountingByPty.clear()
    slot.inFlightTotalChars = 0
  })
  session.rendererInFlightTotalChars = 0
  session.clearDispatcherReadyWatchdog()
}
