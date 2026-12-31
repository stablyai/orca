import { redactPtyIdForDiagnostics } from '#shared/terminal/pty/diagnostics/pty-delivery-diagnostics'
import type {
  PtyHiddenOutputTail,
  PtyModelRestoreReason
} from '#shared/terminal/replay/pty-model-restore-marker'
import { mainDeliveryBreadcrumbs } from '../../../pty/delivery/debug'
import { recordPtyRendererDeliveryPressure } from './accounting'
import type { PtyDataPayload, PtyIpcSession } from '../session'
import {
  escapeBoundaryFields,
  type PtyEscapeBoundary
} from '../../../pty/delivery/pty-escape-boundary'
import { isPtyWindowSlotLive, type PtyWindowDeliverySlot } from './pty-window-holder'
import { windowHearsPty } from '../../../runtime/client/events/window-relay-guard'

export function makePtyDataPayload(
  id: string,
  data: string,
  startSeq: number | undefined,
  containsBackgroundOutput: boolean | undefined,
  rawLength = data.length,
  transformed = false,
  startEscapeBoundary?: PtyEscapeBoundary
): PtyDataPayload {
  const payload: PtyDataPayload = { id, data, ...escapeBoundaryFields(startEscapeBoundary) }
  if (typeof startSeq === 'number') {
    payload.seq = startSeq + rawLength
  }
  if (typeof startSeq === 'number' || rawLength !== data.length || transformed) {
    payload.rawLength = rawLength
  }
  if (transformed) {
    payload.transformed = true
  }
  if (containsBackgroundOutput === true) {
    payload.background = true
  }
  return payload
}

function getPtyPayloadCharCount(payload: { data: string; rawLength?: number }): number {
  return Math.max(0, payload.rawLength ?? payload.data.length)
}

export function sendModelRestoreNeededMarker(
  session: PtyIpcSession,
  id: string,
  reason: PtyModelRestoreReason,
  markerSeq: number | undefined,
  hiddenDropEpisode?: number,
  hiddenTail?: PtyHiddenOutputTail,
  resolvedSlot?: PtyWindowDeliverySlot | null,
  droppedInlineImage?: true
): boolean {
  if (!windowHearsPty(id)) {
    return false
  }
  const slot =
    resolvedSlot !== undefined ? resolvedSlot : session.ptyWindowHolders.resolveLiveSlot(id)
  if (!isPtyWindowSlotLive(slot)) {
    return false
  }
  try {
    slot.webContents.send('pty:modelRestoreNeeded', {
      id,
      reason,
      ...(typeof markerSeq === 'number' ? { markerSeq } : {}),
      ...(typeof hiddenDropEpisode === 'number' ? { hiddenDropEpisode } : {}),
      ...(hiddenTail ? { hiddenTail } : {}),
      ...(droppedInlineImage ? { droppedInlineImage } : {})
    })
  } catch (error) {
    // Disposed frames can throw synchronously on this data path.
    console.error('[pty] renderer model-restore marker send failed', error)
    return false
  }
  return true
}

// One batched message per window keeps the IPC rate flat however many hidden PTYs print.
const HIDDEN_OUTPUT_ACTIVITY_BATCH_MS = 250

/** Tells the holding window a hidden PTY printed bytes that the delivery gate dropped. */
export function sendPtyHiddenOutputActivity(
  session: PtyIpcSession,
  id: string,
  resolvedSlot?: PtyWindowDeliverySlot | null
): void {
  if (!windowHearsPty(id)) {
    return
  }
  const slot =
    resolvedSlot !== undefined ? resolvedSlot : session.ptyWindowHolders.resolveLiveSlot(id)
  if (!slot) {
    return
  }
  if (slot.pendingHiddenOutputActivity) {
    slot.pendingHiddenOutputActivity.add(id)
    return
  }
  slot.pendingHiddenOutputActivity = new Set([id])
  slot.pendingHiddenOutputActivityTimer = setTimeout(() => {
    const ids = slot.pendingHiddenOutputActivity
    slot.pendingHiddenOutputActivity = null
    slot.pendingHiddenOutputActivityTimer = null
    if (!ids || ids.size === 0 || !isPtyWindowSlotLive(slot)) {
      return
    }
    try {
      slot.webContents.send('pty:hiddenOutputActivity', { ids: [...ids] })
    } catch (error) {
      // Disposed frames can throw synchronously on this data path.
      console.error('[pty] renderer hidden-output activity send failed', error)
    }
  }, HIDDEN_OUTPUT_ACTIVITY_BATCH_MS)
}

export function sendPtyDataToRenderer(
  session: PtyIpcSession,
  id: string,
  payload: PtyDataPayload,
  resolvedSlot?: PtyWindowDeliverySlot | null
): boolean {
  const slot =
    resolvedSlot !== undefined ? resolvedSlot : session.ptyWindowHolders.resolveLiveSlot(id)
  if (!slot) {
    return false
  }
  const charCount = getPtyPayloadCharCount(payload)
  const accounting = slot.deliveryAccountingByPty.get(id)
  const hadAccounting = accounting !== undefined
  if (accounting) {
    accounting.sentChars += charCount
    accounting.lastSendAtMs = Date.now()
  } else {
    slot.deliveryAccountingByPty.set(id, {
      sentChars: charCount,
      ackedChars: 0,
      lastSendAtMs: Date.now(),
      lastAckAtMs: null
    })
  }
  slot.inFlightTotalChars += charCount
  session.rendererInFlightTotalChars += charCount
  recordPtyRendererDeliveryPressure(session, id, slot)
  try {
    slot.webContents.send('pty:data', payload)
  } catch (error) {
    const current = slot.deliveryAccountingByPty.get(id)
    if (current) {
      const inFlightBeforeRollback = current.sentChars - current.ackedChars
      current.sentChars = Math.max(0, current.sentChars - charCount)
      current.ackedChars = Math.min(current.ackedChars, current.sentChars)
      const inFlightAfterRollback = current.sentChars - current.ackedChars
      const rollbackDelta = inFlightBeforeRollback - inFlightAfterRollback
      slot.inFlightTotalChars = Math.max(0, slot.inFlightTotalChars - rollbackDelta)
      session.rendererInFlightTotalChars = Math.max(
        0,
        session.rendererInFlightTotalChars - rollbackDelta
      )
      if (!hadAccounting && current.sentChars === 0) {
        slot.deliveryAccountingByPty.delete(id)
      }
    }
    session.rendererDeliveryRestoreNeededPtys.add(id)
    mainDeliveryBreadcrumbs.record('pty-data-send-failed', {
      id: redactPtyIdForDiagnostics(id),
      chars: charCount
    })
    console.error('[pty] renderer data send failed; payload will not be retried', error)
    return false
  }
  if (
    session.rendererDeliveryRestoreNeededPtys.has(id) &&
    sendModelRestoreNeededMarker(
      session,
      id,
      'delivery-heal',
      session.runtime?.parts.output.getPtyOutputSequence(id),
      undefined,
      undefined,
      slot
    )
  ) {
    // Failed sends must leave restore pending.
    session.rendererDeliveryRestoreNeededPtys.delete(id)
  }
  return true
}
