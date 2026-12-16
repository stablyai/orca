import { shouldDropHiddenRendererPtyData } from './pty-hidden-delivery-gate'
import { advanceEscapeBoundary } from './pty-escape-boundary'
import type { PendingPtyData } from './pty-pending-data-drain-contract'
import { isPrioritizedRendererPty } from './visibility-state'
import {
  PTY_ACTIVE_BATCH_FLUSH_CHUNK_CHARS,
  PTY_BATCH_DRAIN_CONTINUE_MS,
  PTY_BATCH_FLUSH_CHUNK_CHARS,
  PTY_BATCH_FLUSH_MAX_WRITES,
  PTY_DISPATCHER_READY_WATCHDOG_MS
} from './constants'
import { makeDroppedOutputPayload } from './pending'
import { pendingPtyDataLength, takePendingPtyFlushSlice } from './pending-pty-chunks'
import { makePtyDataPayload, sendModelRestoreNeededMarker, sendPtyDataToRenderer } from './payload'
import { dropHiddenPendingPtyData } from './hidden-transition'
import { warnIfDroppingHiddenBytesForVisiblePty } from './debug-snapshot'
import { isPtyWindowSlotLive, type PtyWindowDeliverySlot } from './pty-window-holder'
import type { PtyIpcSession } from '../session'

export function clearScheduledPendingDataFlush(session: PtyIpcSession): void {
  if (session.flushTimer) {
    clearTimeout(session.flushTimer)
    session.flushTimer = null
  }
  if (session.flushImmediate) {
    clearImmediate(session.flushImmediate)
    session.flushImmediate = null
  }
}

export function scheduleImmediatePendingDataFlush(session: PtyIpcSession): void {
  if (session.flushImmediate || session.flushTimer) {
    return
  }
  session.flushImmediate = setImmediate(() => session.flushPendingData())
}

export function schedulePendingDataFlush(session: PtyIpcSession, delayMs: number): void {
  if (session.flushTimer || session.flushImmediate) {
    return
  }
  session.flushTimer = setTimeout(() => session.flushPendingData(), delayMs)
}

export function invalidatePendingPtyDrainClassification(
  session: PtyIpcSession,
  id?: string,
  schedule = true
): void {
  const invalidated =
    typeof id === 'string'
      ? session.pendingData.invalidate(id)
      : session.pendingData.invalidateAll()
  if (invalidated && schedule && !session.flushTimer && !session.flushImmediate) {
    schedulePendingDataFlush(session, 0)
  }
}

export function clearDispatcherReadyWatchdogForSlot(slot: PtyWindowDeliverySlot): void {
  if (slot.dispatcherReadyWatchdogTimer) {
    clearTimeout(slot.dispatcherReadyWatchdogTimer)
    slot.dispatcherReadyWatchdogTimer = null
  }
}

export function clearDispatcherReadyWatchdog(
  session: PtyIpcSession,
  slot?: PtyWindowDeliverySlot | null
): void {
  if (slot) {
    clearDispatcherReadyWatchdogForSlot(slot)
    return
  }
  session.ptyWindowHolders.forEachSlot(clearDispatcherReadyWatchdogForSlot)
}

export function armDispatcherReadyWatchdog(
  session: PtyIpcSession,
  slot: PtyWindowDeliverySlot
): void {
  clearDispatcherReadyWatchdogForSlot(slot)
  if (!isPtyWindowSlotLive(slot)) {
    return
  }
  // A lost readiness handshake must not hold output forever; unref the recovery watchdog.
  slot.dispatcherReadyWatchdogTimer = setTimeout(() => {
    slot.dispatcherReadyWatchdogTimer = null
    if (slot.dispatcherReady || !isPtyWindowSlotLive(slot)) {
      return
    }
    slot.dispatcherReady = true
    session.rendererDispatcherReadyForcedCount += 1
    session.pendingData.reactivateBlocked()
    schedulePendingDataFlush(session, 0)
  }, PTY_DISPATCHER_READY_WATCHDOG_MS)
  slot.dispatcherReadyWatchdogTimer.unref?.()
}

export function clearFlushTimerIfIdle(session: PtyIpcSession): void {
  if (session.pendingData.size > 0) {
    return
  }
  clearScheduledPendingDataFlush(session)
}

export function flushPendingData(session: PtyIpcSession): void {
  clearScheduledPendingDataFlush(session)
  if (!session.ptyWindowHolders.hasAnyLiveWindow()) {
    // Resume before wiping bookkeeping; no later drain can release these producers.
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
    return
  }
  // Ordinary boot-window data is blocked in the queue; hidden-droppable entries still retire before renderer readiness.
  const settings = session.getSettings?.()
  let writes = 0
  let sendFailed = false
  let prioritizedRemainderPtyId: string | null = null
  const round = session.pendingData.beginRound()
  let creditReleasedDuringFlush = false
  session.pendingDataFlushActive = true
  session.pendingDataCreditReleasedDuringFlush = false
  try {
    while (writes < PTY_BATCH_FLUSH_MAX_WRITES) {
      const selection = session.pendingData.takeNext(round)
      if (!selection) {
        break
      }
      const { id, pending } = selection
      const slot = session.ptyWindowHolders.resolveLiveSlot(id)
      if (!slot) {
        session.pendingData.remove(selection)
        session.pendingOverflowMarkedPtys.delete(id)
        session.producerFlowControl.release(id)
        continue
      }
      // The model already owns hidden bytes; discard delivery and restore from its snapshot on reveal.
      if (
        shouldDropHiddenRendererPtyData(id, settings) &&
        !(pending.droppedOutput === true && pending.data)
      ) {
        session.pendingData.remove(selection)
        session.pendingOverflowMarkedPtys.delete(id)
        if (prioritizedRemainderPtyId === id) {
          prioritizedRemainderPtyId = null
        }
        session.updateProducerFlowControl(id)
        const drop = dropHiddenPendingPtyData(session, id, pending)
        warnIfDroppingHiddenBytesForVisiblePty(session, id, pendingPtyDataLength(pending))
        if (drop.shouldEmitRestoreMarker) {
          sendModelRestoreNeededMarker(
            session,
            id,
            'hidden-drop',
            session.runtime?.getPtyOutputSequence(id),
            drop.hiddenDropEpisode,
            undefined,
            slot
          )
        }
        continue
      }
      const isActivePty = isPrioritizedRendererPty(id)
      if (
        !slot.dispatcherReady ||
        !session.canSendPtyDataToRenderer(id, { interactive: isActivePty }, slot)
      ) {
        session.pendingData.block(selection)
        if (prioritizedRemainderPtyId === id) {
          prioritizedRemainderPtyId = null
        }
        continue
      }
      if (pending.droppedOutput === true) {
        session.pendingData.remove(selection)
        if (prioritizedRemainderPtyId === id) {
          prioritizedRemainderPtyId = null
        }
        session.updateProducerFlowControl(id)
        // A pending-cap gap requires snapshot repaint; only salvaged query bytes remain in data.
        if (!sendPtyDataToRenderer(session, id, makeDroppedOutputPayload(id, pending), slot)) {
          sendFailed = true
          break
        }
        writes++
        continue
      }
      const indivisible = pending.transformed === true
      // Keep synchronized frames intact or xterm holds painting until the closing escape or its timeout.
      const { chunk, remainder } = takePendingPtyFlushSlice(
        pending,
        isActivePty ? PTY_ACTIVE_BATCH_FLUSH_CHUNK_CHARS : PTY_BATCH_FLUSH_CHUNK_CHARS,
        indivisible
      )
      if (remainder) {
        const nextPending: PendingPtyData = remainder
        if (typeof pending.startSeq === 'number') {
          nextPending.startSeq = pending.startSeq + chunk.length
        }
        if (pending.containsBackgroundOutput === true) {
          nextPending.containsBackgroundOutput = true
        }
        const remainderEscapeBoundary = advanceEscapeBoundary(
          pending.startEscapeBoundary === undefined ? '' : pending.startEscapeBoundary,
          chunk
        )
        if (remainderEscapeBoundary !== '') {
          nextPending.startEscapeBoundary = remainderEscapeBoundary
        }
        session.pendingData.replaceWithRemainder(selection, nextPending)
        if (isActivePty) {
          prioritizedRemainderPtyId = id
        } else if (prioritizedRemainderPtyId === id) {
          prioritizedRemainderPtyId = null
        }
      } else {
        session.pendingData.remove(selection)
        session.pendingOverflowMarkedPtys.delete(id)
        if (prioritizedRemainderPtyId === id) {
          prioritizedRemainderPtyId = null
        }
      }
      session.updateProducerFlowControl(id)
      const sent = sendPtyDataToRenderer(
        session,
        id,
        makePtyDataPayload(
          id,
          chunk,
          pending.startSeq,
          pending.containsBackgroundOutput,
          pending.rawLength,
          pending.transformed,
          pending.startEscapeBoundary
        ),
        slot
      )
      if (!sent) {
        sendFailed = true
        break
      }
      writes++
    }
  } finally {
    session.pendingDataFlushActive = false
    creditReleasedDuringFlush = session.pendingDataCreditReleasedDuringFlush
    session.pendingDataCreditReleasedDuringFlush = false
    session.pendingData.endRound(round)
  }
  if (
    session.ptyWindowHolders.hasAnyReadyWindow() &&
    session.pendingData.size > 0 &&
    writes === 0 &&
    !sendFailed
  ) {
    session.ackGatedFlushSkipCount++
  }
  if (sendFailed && session.pendingData.size > 0) {
    clearScheduledPendingDataFlush(session)
    schedulePendingDataFlush(session, PTY_BATCH_DRAIN_CONTINUE_MS)
    return
  }
  if (session.pendingData.size > 0 && (writes > 0 || creditReleasedDuringFlush)) {
    const canContinuePrioritizedImmediate =
      prioritizedRemainderPtyId !== null &&
      Boolean(session.pendingData.get(prioritizedRemainderPtyId)) &&
      session.canSendPtyDataToRenderer(prioritizedRemainderPtyId, { interactive: true })
    if (canContinuePrioritizedImmediate) {
      scheduleImmediatePendingDataFlush(session)
    } else {
      // Yield between slices so background floods do not delay keystroke writes.
      schedulePendingDataFlush(session, writes > 0 ? PTY_BATCH_DRAIN_CONTINUE_MS : 0)
    }
  }
}
