import { shouldDropHiddenRendererPtyData } from '../../../pty/delivery/pty-hidden-delivery-gate'
import { advanceEscapeBoundary } from '../../../pty/delivery/pty-escape-boundary'
import type { PendingPtyData } from '../../../pty/delivery/pty-pending-data-drain-contract'
import { activeRendererPtys, lastInputAtByPty } from '../../../pty/delivery/visibility-state'
import {
  PTY_BATCH_DRAIN_CONTINUE_MS,
  PTY_BATCH_FLUSH_CHUNK_CHARS,
  PTY_BATCH_FLUSH_MAX_WRITES,
  PTY_BATCH_LATE_FLUSH_INPUT_QUIET_MS,
  PTY_BATCH_LATE_FLUSH_MAX_IN_FLIGHT_CHARS,
  PTY_BATCH_LATE_FLUSH_MAX_WRITES,
  PTY_DISPATCHER_READY_WATCHDOG_MS
} from '../../../pty/delivery/constants'
import { makeDroppedOutputPayload } from './pending'
import {
  pendingPtyDataLength,
  takePendingPtyFlushSlice
} from '../../../pty/delivery/pending-pty-chunks'
import { makePtyDataPayload, sendModelRestoreNeededMarker, sendPtyDataToRenderer } from './payload'
import { dropHiddenPendingPtyData } from './hidden-transition'
import { warnIfDroppingHiddenBytesForVisiblePty } from './debug-snapshot'
import { isPtyWindowSlotLive, type PtyWindowDeliverySlot } from './pty-window-holder'
import type { PtyIpcSession } from '../session'

export function schedulePendingDataFlush(session: PtyIpcSession, delayMs: number): void {
  if (session.flushTimer) {
    return
  }
  session.flushDueAtMs = performance.now() + Math.max(delayMs, PTY_BATCH_DRAIN_CONTINUE_MS)
  session.flushTimer = setTimeout(() => session.flushPendingData(), delayMs)
}

/** Windows rounds a 1 ms timer up to about 15.6 ms; a late flush sends what the missed ticks would have sent. */
function maxWritesForFlush(session: PtyIpcSession): number {
  if (process.platform !== 'win32') {
    return PTY_BATCH_FLUSH_MAX_WRITES
  }
  const now = performance.now()
  const missedTicks = Math.floor((now - session.flushDueAtMs) / PTY_BATCH_DRAIN_CONTINUE_MS)
  if (missedTicks < 1) {
    return PTY_BATCH_FLUSH_MAX_WRITES
  }
  // While the user types, keep the small slice so echoes do not queue behind a burst.
  for (const lastInputAt of lastInputAtByPty.values()) {
    if (now - lastInputAt <= PTY_BATCH_LATE_FLUSH_INPUT_QUIET_MS) {
      return PTY_BATCH_FLUSH_MAX_WRITES
    }
  }
  return Math.min(PTY_BATCH_LATE_FLUSH_MAX_WRITES, (missedTicks + 1) * PTY_BATCH_FLUSH_MAX_WRITES)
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
  if (invalidated && schedule && !session.flushTimer) {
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
  if (session.pendingData.size > 0 || session.flushTimer === null) {
    return
  }
  clearTimeout(session.flushTimer)
  session.flushTimer = null
}

export function flushPendingData(session: PtyIpcSession): void {
  session.flushTimer = null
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
  const maxWrites = maxWritesForFlush(session)
  let writes = 0
  let sendFailed = false
  let round = session.pendingData.beginRound()
  let writesBeforeRound = 0
  let creditReleasedDuringFlush = false
  session.pendingDataFlushActive = true
  session.pendingDataCreditReleasedDuringFlush = false
  try {
    while (
      writes < PTY_BATCH_FLUSH_MAX_WRITES ||
      (writes < maxWrites &&
        session.rendererInFlightTotalChars < PTY_BATCH_LATE_FLUSH_MAX_IN_FLIGHT_CHARS)
    ) {
      const selection = session.pendingData.takeNext(round)
      if (!selection) {
        // A round gives each PTY one slice, so a late flush needs further rounds to catch up.
        if (
          maxWrites === PTY_BATCH_FLUSH_MAX_WRITES ||
          writes === writesBeforeRound ||
          writes >= maxWrites
        ) {
          break
        }
        writesBeforeRound = writes
        session.pendingData.endRound(round)
        round = session.pendingData.beginRound()
        continue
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
        const drop = dropHiddenPendingPtyData(session, id, pending)
        session.updateProducerFlowControl(id)
        warnIfDroppingHiddenBytesForVisiblePty(session, id, pendingPtyDataLength(pending))
        if (drop.shouldEmitRestoreMarker) {
          sendModelRestoreNeededMarker(
            session,
            id,
            'hidden-drop',
            session.runtime?.parts.output.getPtyOutputSequence(id),
            drop.hiddenDropEpisode,
            undefined,
            slot
          )
        }
        continue
      }
      if (
        !slot.dispatcherReady ||
        !session.canSendPtyDataToRenderer(id, { interactive: activeRendererPtys.has(id) }, slot)
      ) {
        session.pendingData.block(selection)
        continue
      }
      if (pending.droppedOutput === true) {
        session.pendingData.remove(selection)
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
        PTY_BATCH_FLUSH_CHUNK_CHARS,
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
      } else {
        session.pendingData.remove(selection)
        session.pendingOverflowMarkedPtys.delete(id)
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
    if (session.flushTimer) {
      clearTimeout(session.flushTimer)
      session.flushTimer = null
    }
    schedulePendingDataFlush(session, PTY_BATCH_DRAIN_CONTINUE_MS)
    return
  }
  if (session.pendingData.size > 0 && (writes > 0 || creditReleasedDuringFlush)) {
    // Yield between slices so background floods do not delay keystroke writes.
    schedulePendingDataFlush(session, writes > 0 ? PTY_BATCH_DRAIN_CONTINUE_MS : 0)
  }
}
