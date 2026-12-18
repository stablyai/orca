import {
  isHiddenPtyTailReplayEnabled,
  recordHiddenRendererPtyDataDrop,
  shouldDropHiddenRendererPtyData
} from './pty-hidden-delivery-gate'
import {
  rendererVisibilityKnownPtys,
  visibleRendererPtys,
  activeRendererPtys
} from './visibility-state'
import {
  DROPPED_QUERY_SALVAGE_MAX_CHARS,
  INTERACTIVE_REDRAW_MAX_CHARS,
  PTY_BATCH_INTERVAL_MS
} from './constants'
import { resolveTerminalInlineImagesEnabled } from '../../../../shared/terminal/images/terminal-inline-images-settings'
import { extractSixelReadQueries } from '../../../../shared/terminal/protocol/queries/terminal-reply-query-extraction'
import { appendPendingPtyData, makeDroppedOutputPayload, toDroppedOutputSentinel } from './pending'
import { pendingPtyDataLength, pendingPtyDataText } from './pending-pty-chunks'
import {
  sendModelRestoreNeededMarker,
  sendPtyDataToRenderer,
  sendPtyHiddenOutputActivity
} from './payload'
import { shouldSendInteractiveOutputNow } from './interactive'
import { requestDeliveryResyncForGatedPty } from './accounting'
import { warnIfDroppingHiddenBytesForVisiblePty } from './debug-snapshot'
import { clearFlushTimerIfIdle } from './flush'
import { invalidateHiddenRendererPtyTail } from './hidden-transition'
import { advancePtyEscapeBoundary, escapeBoundaryFields } from './pty-escape-boundary'
import type { PtyIpcSession } from '../session'
import type { PendingPtyData } from './pty-pending-data-drain-contract'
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

function queueHiddenSixelReadQueries(session: PtyIpcSession, id: string, data: string): void {
  const pending = session.pendingData.get(id)
  const queued = pending?.data ?? ''
  const queries = extractSixelReadQueries(data, DROPPED_QUERY_SALVAGE_MAX_CHARS - queued.length)
  if (!queries) {
    return
  }
  // The renderer ImageAddon owns canvas geometry and the current palette.
  session.setPendingPtyData(id, { ...pending, data: queued + queries, droppedOutput: true })
  session.updateProducerFlowControl(id)
  session.schedulePendingDataFlush(0)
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
  const rawLength = payload.sequenceChars ?? payload.data.length
  const preservesSeq = !payload.transformed && rawLength === payload.data.length
  const startSeq = typeof outputSeq === 'number' ? Math.max(0, outputSeq - rawLength) : undefined
  // Advance before any early return: bytes accepted without a renderer still move the stream's parser.
  // Zero-sequence payloads are query copies salvaged from a provider gap, not stream bytes.
  const isQueryCopy = payload.sequenceChars === 0
  const preScanned = isQueryCopy
    ? undefined
    : session.runtime?.consumeLastPtyEscapeBoundary?.(payload.id, payload.data)
  const startEscapeBoundary = isQueryCopy
    ? ''
    : advancePtyEscapeBoundary(payload.id, payload.data, preScanned)
  const slot = session.ptyWindowHolders.resolveLiveSlot(payload.id)
  if (!slot) {
    if (!session.ptyWindowHolders.hasAnyLiveWindow()) {
      if (session.flushTimer) {
        clearTimeout(session.flushTimer)
        session.flushTimer = null
      }
      session.producerFlowControl.releaseAll()
      session.clearDeliveryResyncProbe()
      session.clearPendingPtyData()
      session.pendingOverflowMarkedPtys.clear()
      session.ptyWindowHolders.forEachSlot((windowSlot) => {
        windowSlot.deliveryAccountingByPty.clear()
        windowSlot.inFlightTotalChars = 0
      })
      session.rendererInFlightTotalChars = 0
      session.clearDispatcherReadyWatchdog()
    } else {
      session.producerFlowControl.release(payload.id)
      session.deletePendingPtyData(payload.id)
      session.pendingOverflowMarkedPtys.delete(payload.id)
    }
    return
  }
  if (session.rendererExitingPtyIds.has(payload.id) || !windowHearsPty(payload.id)) {
    return
  }
  const settings = session.getSettings?.()
  if (shouldDropHiddenRendererPtyData(payload.id, settings)) {
    // Bytes still queued are dropped with this chunk, so a tail starting here would skip them.
    const tailChunk =
      isHiddenPtyTailReplayEnabled(settings) &&
      preservesSeq &&
      startSeq !== undefined &&
      !isQueryCopy &&
      !session.pendingData.get(payload.id)
        ? { data: payload.data, startSeq, startsAtGround: startEscapeBoundary === '' }
        : undefined
    discardPendingPtyDataAcrossGap(session, payload.id)
    const droppedChars = payload.data.length
    const drop = recordHiddenRendererPtyDataDrop(payload.id, droppedChars, undefined, tailChunk)
    warnIfDroppingHiddenBytesForVisiblePty(session, payload.id, droppedChars)
    if (drop.shouldEmitActivityNotice) {
      sendPtyHiddenOutputActivity(session, payload.id, slot)
    }
    if (drop.shouldEmitRestoreMarker) {
      sendModelRestoreNeededMarker(
        session,
        payload.id,
        'hidden-drop',
        outputSeq,
        drop.hiddenDropEpisode,
        undefined,
        slot
      )
    }
    const tail =
      preScanned?.beforeStatePrefix === startEscapeBoundary ? (preScanned.beforeTail ?? '') : ''
    const data = tail + payload.data
    if (
      data.includes('\x1b[?') &&
      resolveTerminalInlineImagesEnabled(settings?.terminalInlineImages) &&
      !session.runtime?.hasRemoteTerminalViewSubscriber?.(payload.id)
    ) {
      queueHiddenSixelReadQueries(session, payload.id, data)
    }
    return
  }
  if (payload.data.length === 0 && !payload.transformed) {
    return
  }
  // Delivering past a retained tail leaves its bytes as a gap in the renderer's stream.
  invalidateHiddenRendererPtyTail(session, payload.id, startSeq ?? outputSeq)
  const containsBackgroundOutput = rendererPtyIsKnownHidden(payload.id)
  const overflowMarkedBeforeAppend = session.pendingOverflowMarkedPtys.has(payload.id)
  const queued = session.pendingData.get(payload.id)
  const pending = appendPendingPtyData(
    session,
    payload.id,
    // Query copies ride the drop sentinel: the renderer answers them without treating them as stream bytes.
    isQueryCopy
      ? queued
        ? asDropSentinel(session, queued)
        : { data: '', droppedOutput: true }
      : queued,
    payload.data,
    startSeq,
    preservesSeq,
    containsBackgroundOutput,
    rawLength,
    payload.transformed === true,
    startEscapeBoundary
  )
  const shouldEmitPendingCapRestoreMarker =
    pending.droppedOutput === true &&
    !overflowMarkedBeforeAppend &&
    session.pendingOverflowMarkedPtys.has(payload.id)
  const nextData =
    pending.droppedOutput === true
      ? makeDroppedOutputPayload(payload.id, pending).data
      : pendingPtyDataLength(pending) > INTERACTIVE_REDRAW_MAX_CHARS
        ? null
        : pendingPtyDataText(pending)
  const isInteractiveOutput = shouldSendInteractiveOutputNow(
    payload.id,
    nextData,
    performance.now()
  )
  if (isInteractiveOutput && nextData !== null && slot.dispatcherReady) {
    if (!session.canSendPtyDataToRenderer(payload.id, { interactive: true }, slot)) {
      session.setPendingPtyData(payload.id, pending)
      if (shouldEmitPendingCapRestoreMarker) {
        sendModelRestoreNeededMarker(
          session,
          payload.id,
          'pending-cap',
          outputSeq,
          undefined,
          undefined,
          slot
        )
      }
      session.updateProducerFlowControl(payload.id)
      requestDeliveryResyncForGatedPty(session, slot)
      return
    }
    session.deletePendingPtyData(payload.id)
    clearFlushTimerIfIdle(session)
    if (shouldEmitPendingCapRestoreMarker) {
      sendModelRestoreNeededMarker(
        session,
        payload.id,
        'pending-cap',
        outputSeq,
        undefined,
        undefined,
        slot
      )
    }
    session.pendingOverflowMarkedPtys.delete(payload.id)
    try {
      sendPtyDataToRenderer(
        session,
        payload.id,
        pending.droppedOutput === true
          ? makeDroppedOutputPayload(payload.id, pending)
          : {
              id: payload.id,
              data: nextData,
              ...(typeof pending.startSeq === 'number'
                ? {
                    seq: pending.startSeq + (pending.rawLength ?? nextData.length),
                    rawLength: pending.rawLength ?? nextData.length
                  }
                : {}),
              ...(pending.transformed ? { transformed: true } : {}),
              ...(pending.containsBackgroundOutput === true ? { background: true } : {}),
              ...escapeBoundaryFields(pending.startEscapeBoundary)
            },
        slot
      )
    } finally {
      session.updateProducerFlowControl(payload.id)
    }
    return
  }
  session.setPendingPtyData(payload.id, pending)
  if (shouldEmitPendingCapRestoreMarker) {
    sendModelRestoreNeededMarker(
      session,
      payload.id,
      'pending-cap',
      outputSeq,
      undefined,
      undefined,
      slot
    )
  }
  session.updateProducerFlowControl(payload.id)
  if (
    !session.canSendPtyDataToRenderer(
      payload.id,
      {
        interactive: activeRendererPtys.has(payload.id)
      },
      slot
    )
  ) {
    requestDeliveryResyncForGatedPty(session, slot)
  }
  if (!session.flushTimer) {
    session.schedulePendingDataFlush(PTY_BATCH_INTERVAL_MS)
  }
}
