import {
  isHiddenPtyTailReplayEnabled,
  recordHiddenRendererPtyDataDrop,
  shouldDropHiddenRendererPtyData
} from '../../../pty/delivery/pty-hidden-delivery-gate'
import {
  rendererVisibilityKnownPtys,
  visibleRendererPtys,
  activeRendererPtys
} from '../../../pty/delivery/visibility-state'
import {
  INTERACTIVE_REDRAW_MAX_CHARS,
  PTY_BATCH_INTERVAL_MS
} from '../../../pty/delivery/constants'
import { appendPendingPtyData, makeDroppedOutputPayload, toDroppedOutputSentinel } from './pending'
import { pendingPtyDataLength, pendingPtyDataText } from '../../../pty/delivery/pending-pty-chunks'
import {
  sendModelRestoreNeededMarker,
  sendPtyDataToRenderer,
  sendPtyHiddenOutputActivity
} from './payload'
import { shouldSendInteractiveOutputNow } from '../../../pty/delivery/interactive'
import { requestDeliveryResyncForGatedPty, resetDeliveryWithoutWindow } from './accounting'
import { warnIfDroppingHiddenBytesForVisiblePty } from './debug-snapshot'
import { clearFlushTimerIfIdle } from './flush'
import { invalidateHiddenRendererPtyTail } from './hidden-transition'
import {
  advancePtyEscapeBoundary,
  escapeBoundaryFields,
  type PtyEscapeBoundary
} from '../../../pty/delivery/pty-escape-boundary'
import {
  hasInlineImageOutput,
  pendingDrewInlineImage
} from '../../../pty/delivery/pty-inline-image-output'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { PtyDataPayload, PtyIpcSession } from '../session'
import type { PtyWindowDeliverySlot } from './pty-window-holder'
import type { PendingPtyData } from '../../../pty/delivery/pty-pending-data-drain-contract'
import { windowHearsPty } from '../../../runtime/client/events/window-relay-guard'

export function rendererPtyIsKnownHidden(id: string): boolean {
  return rendererVisibilityKnownPtys.has(id) && !visibleRendererPtys.has(id)
}

/**
 * Bytes queued before a gap must not be batched with bytes after it: the batch would claim the
 * pre-gap start boundary for a post-gap tail. Like the pending cap, keep only the queries and mode
 * state it carried; the renderer restores the gap from a snapshot.
 */
export function discardPendingPtyDataAcrossGap(session: PtyIpcSession, id: string): void {
  const pending = session.pendingData.get(id)
  if (!pending) {
    return
  }
  let sentinel = asDropSentinel(session, pending)
  // Bytes after the gap cannot continue a partial mode-2031 reply from before it, even one an
  // earlier drop's sentinel still carries.
  if (sentinel.droppedMode2031ScanState?.tail) {
    sentinel = {
      ...sentinel,
      droppedMode2031ScanState: { ...sentinel.droppedMode2031ScanState, tail: '' }
    }
  }
  if (sentinel !== pending) {
    session.setPendingPtyData(id, sentinel)
    session.updateProducerFlowControl(id)
  }
}

function asDropSentinel(session: PtyIpcSession, pending: PendingPtyData): PendingPtyData {
  if (pending.droppedOutput === true) {
    return pending
  }
  session.pendingDroppedChars += pendingPtyDataLength(pending)
  return toDroppedOutputSentinel(pending)
}

/** No live window holds this PTY, so nothing of it may wait for one. */
function releaseUnheldPty(session: PtyIpcSession, id: string): void {
  if (session.ptyWindowHolders.hasAnyLiveWindow()) {
    session.producerFlowControl.release(id)
    session.deletePendingPtyData(id)
    session.pendingOverflowMarkedPtys.delete(id)
    return
  }
  if (session.flushTimer) {
    clearTimeout(session.flushTimer)
    session.flushTimer = null
  }
  resetDeliveryWithoutWindow(session)
}

/** The model already owns hidden bytes: count them and tell the window what it will have to restore. */
function dropHiddenChunk(
  session: PtyIpcSession,
  { id, data }: { id: string; data: string },
  outputSeq: number | undefined,
  /** Undefined when the chunk cannot be replayed at an exact place in the stream. */
  replaySeq: number | undefined,
  startEscapeBoundary: PtyEscapeBoundary,
  slot: PtyWindowDeliverySlot,
  settings: GlobalSettings | undefined
): void {
  // Bytes still queued are dropped with this chunk, so a tail starting here would skip them.
  const queued = session.pendingData.get(id)
  const tailChunk =
    isHiddenPtyTailReplayEnabled(settings) && replaySeq !== undefined && !queued
      ? { data, startSeq: replaySeq, startsAtGround: startEscapeBoundary === '' }
      : undefined
  const drewInlineImage =
    hasInlineImageOutput(data, startEscapeBoundary) ||
    (queued !== undefined && pendingDrewInlineImage(queued))
  discardPendingPtyDataAcrossGap(session, id)
  const drop = recordHiddenRendererPtyDataDrop(
    id,
    data.length,
    undefined,
    tailChunk,
    drewInlineImage
  )
  warnIfDroppingHiddenBytesForVisiblePty(session, id, data.length)
  if (drop.shouldEmitActivityNotice) {
    sendPtyHiddenOutputActivity(session, id, slot)
  }
  if (drop.shouldEmitRestoreMarker) {
    sendModelRestoreNeededMarker(
      session,
      id,
      'hidden-drop',
      outputSeq,
      drop.hiddenDropEpisode,
      undefined,
      slot
    )
  }
}

/** What the renderer would get for `pending` now; null when it is too long to be an echo or a small redraw. */
function interactiveCandidateData(id: string, pending: PendingPtyData): string | null {
  if (pending.droppedOutput === true) {
    return makeDroppedOutputPayload(id, pending).data
  }
  return pendingPtyDataLength(pending) > INTERACTIVE_REDRAW_MAX_CHARS
    ? null
    : pendingPtyDataText(pending)
}

function makeInteractivePayload(id: string, pending: PendingPtyData, data: string): PtyDataPayload {
  if (pending.droppedOutput === true) {
    return makeDroppedOutputPayload(id, pending)
  }
  return {
    id,
    data,
    ...(typeof pending.startSeq === 'number'
      ? {
          seq: pending.startSeq + (pending.rawLength ?? data.length),
          rawLength: pending.rawLength ?? data.length
        }
      : {}),
    ...(pending.transformed ? { transformed: true } : {}),
    ...(pending.containsBackgroundOutput === true ? { background: true } : {}),
    ...escapeBoundaryFields(pending.startEscapeBoundary)
  }
}

function sendPendingCapMarker(
  session: PtyIpcSession,
  id: string,
  outputSeq: number | undefined,
  slot: PtyWindowDeliverySlot
): void {
  sendModelRestoreNeededMarker(session, id, 'pending-cap', outputSeq, undefined, undefined, slot)
}

export function acceptPtyDataForRenderer(
  session: PtyIpcSession,
  payload: {
    id: string
    data: string
    sequenceChars?: number
    transformed?: boolean
  },
  outputSeq: number | undefined
): void {
  const { id, data } = payload
  const rawLength = payload.sequenceChars ?? data.length
  const preservesSeq = !payload.transformed && rawLength === data.length
  const startSeq = typeof outputSeq === 'number' ? Math.max(0, outputSeq - rawLength) : undefined
  // Advance before any early return: bytes accepted without a renderer still move the stream's parser.
  // Zero-sequence payloads are query copies salvaged from a provider gap, not stream bytes.
  const isQueryCopy = payload.sequenceChars === 0
  const startEscapeBoundary = isQueryCopy
    ? ''
    : advancePtyEscapeBoundary(
        id,
        data,
        session.runtime?.parts.output.consumeLastPtyEscapeBoundary(id, data)
      )
  const slot = session.ptyWindowHolders.resolveLiveSlot(id)
  if (!slot) {
    releaseUnheldPty(session, id)
    return
  }
  if (session.rendererExitingPtyIds.has(id) || !windowHearsPty(id)) {
    return
  }
  const settings = session.getSettings?.()
  if (shouldDropHiddenRendererPtyData(id, settings)) {
    const replaySeq = preservesSeq && !isQueryCopy ? startSeq : undefined
    dropHiddenChunk(session, payload, outputSeq, replaySeq, startEscapeBoundary, slot, settings)
    return
  }
  if (data.length === 0 && !payload.transformed) {
    return
  }
  // Delivering past a retained tail leaves its bytes as a gap in the renderer's stream.
  invalidateHiddenRendererPtyTail(session, id, startSeq ?? outputSeq)
  const containsBackgroundOutput = rendererPtyIsKnownHidden(id)
  const wasOverflowMarked = session.pendingOverflowMarkedPtys.has(id)
  let queued = session.pendingData.get(id)
  if (isQueryCopy) {
    // Query copies ride the drop sentinel: the renderer answers them without treating them as stream bytes.
    queued = queued ? asDropSentinel(session, queued) : { data: '', droppedOutput: true }
  }
  const pending = appendPendingPtyData(
    session,
    id,
    queued,
    data,
    startSeq,
    preservesSeq,
    containsBackgroundOutput,
    rawLength,
    payload.transformed === true,
    startEscapeBoundary
  )
  const passedCapNow =
    pending.droppedOutput === true &&
    !wasOverflowMarked &&
    session.pendingOverflowMarkedPtys.has(id)
  const interactiveData = interactiveCandidateData(id, pending)
  const isInteractive =
    shouldSendInteractiveOutputNow(id, interactiveData, performance.now()) &&
    interactiveData !== null &&
    slot.dispatcherReady
  if (isInteractive && session.canSendPtyDataToRenderer(id, { interactive: true }, slot)) {
    session.deletePendingPtyData(id)
    clearFlushTimerIfIdle(session)
    if (passedCapNow) {
      sendPendingCapMarker(session, id, outputSeq, slot)
    }
    session.pendingOverflowMarkedPtys.delete(id)
    try {
      sendPtyDataToRenderer(session, id, makeInteractivePayload(id, pending, interactiveData), slot)
    } finally {
      session.updateProducerFlowControl(id)
    }
    return
  }
  session.setPendingPtyData(id, pending)
  if (passedCapNow) {
    sendPendingCapMarker(session, id, outputSeq, slot)
  }
  session.updateProducerFlowControl(id)
  // Gated although the user is typing: the next ACK flushes it, so no batch timer here.
  if (isInteractive) {
    requestDeliveryResyncForGatedPty(session, slot)
    return
  }
  if (!session.canSendPtyDataToRenderer(id, { interactive: activeRendererPtys.has(id) }, slot)) {
    requestDeliveryResyncForGatedPty(session, slot)
  }
  if (!session.flushTimer) {
    session.schedulePendingDataFlush(PTY_BATCH_INTERVAL_MS)
  }
}
