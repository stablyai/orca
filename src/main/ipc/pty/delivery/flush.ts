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
import { resetDeliveryWithoutWindow } from './accounting'
import { makeDroppedOutputPayload } from './pending'
import {
  pendingPtyDataLength,
  takePendingPtyFlushSlice
} from '../../../pty/delivery/pending-pty-chunks'
import { makePtyDataPayload, sendModelRestoreNeededMarker, sendPtyDataToRenderer } from './payload'
import { dropHiddenPendingPtyData } from './hidden-transition'
import { warnIfDroppingHiddenBytesForVisiblePty } from './debug-snapshot'
import { isPtyWindowSlotLive, type PtyWindowDeliverySlot } from './pty-window-holder'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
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

type QueuedSelection = NonNullable<ReturnType<PtyIpcSession['pendingData']['takeNext']>>

/** What one queued PTY's turn did; only 'sent' counts against the writes a flush may make. */
type DeliveryStep = 'sent' | 'nothing-sent' | 'send-failed'

/** The model already owns hidden bytes; discard delivery and restore from its snapshot on reveal. */
function retireHiddenSelection(
  session: PtyIpcSession,
  selection: QueuedSelection,
  slot: PtyWindowDeliverySlot
): void {
  const { id, pending } = selection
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
}

/** Carries the batch's position and marks over to the part that stays queued behind `sentChunk`. */
function continuePendingAfter(
  pending: PendingPtyData,
  sentChunk: string,
  remainder: PendingPtyData
): void {
  if (typeof pending.startSeq === 'number') {
    remainder.startSeq = pending.startSeq + sentChunk.length
  }
  if (pending.containsBackgroundOutput === true) {
    remainder.containsBackgroundOutput = true
  }
  const escapeBoundary = advanceEscapeBoundary(
    pending.startEscapeBoundary === undefined ? '' : pending.startEscapeBoundary,
    sentChunk
  )
  if (escapeBoundary !== '') {
    remainder.startEscapeBoundary = escapeBoundary
  }
}

function sendNextSlice(
  session: PtyIpcSession,
  selection: QueuedSelection,
  slot: PtyWindowDeliverySlot
): DeliveryStep {
  const { id, pending } = selection
  const indivisible = pending.transformed === true
  // Keep synchronized frames intact or xterm holds painting until the closing escape or its timeout.
  const { chunk, remainder } = takePendingPtyFlushSlice(
    pending,
    PTY_BATCH_FLUSH_CHUNK_CHARS,
    indivisible
  )
  if (remainder) {
    continuePendingAfter(pending, chunk, remainder)
    session.pendingData.replaceWithRemainder(selection, remainder)
  } else {
    session.pendingData.remove(selection)
    session.pendingOverflowMarkedPtys.delete(id)
  }
  session.updateProducerFlowControl(id)
  const payload = makePtyDataPayload(
    id,
    chunk,
    pending.startSeq,
    pending.containsBackgroundOutput,
    pending.rawLength,
    pending.transformed,
    pending.startEscapeBoundary
  )
  return sendPtyDataToRenderer(session, id, payload, slot) ? 'sent' : 'send-failed'
}

function deliverSelection(
  session: PtyIpcSession,
  selection: QueuedSelection,
  settings: GlobalSettings | undefined
): DeliveryStep {
  const { id, pending } = selection
  const slot = session.ptyWindowHolders.resolveLiveSlot(id)
  if (!slot) {
    session.pendingData.remove(selection)
    session.pendingOverflowMarkedPtys.delete(id)
    session.producerFlowControl.release(id)
    return 'nothing-sent'
  }
  const holdsSalvagedQueries = pending.droppedOutput === true && pending.data
  if (shouldDropHiddenRendererPtyData(id, settings) && !holdsSalvagedQueries) {
    retireHiddenSelection(session, selection, slot)
    return 'nothing-sent'
  }
  if (
    !slot.dispatcherReady ||
    !session.canSendPtyDataToRenderer(id, { interactive: activeRendererPtys.has(id) }, slot)
  ) {
    session.pendingData.block(selection)
    return 'nothing-sent'
  }
  if (pending.droppedOutput === true) {
    session.pendingData.remove(selection)
    session.updateProducerFlowControl(id)
    // A pending-cap gap requires snapshot repaint; only salvaged query bytes remain in data.
    const payload = makeDroppedOutputPayload(id, pending)
    return sendPtyDataToRenderer(session, id, payload, slot) ? 'sent' : 'send-failed'
  }
  return sendNextSlice(session, selection, slot)
}

function scheduleFlushOfRest(
  session: PtyIpcSession,
  writes: number,
  sendFailed: boolean,
  creditReleased: boolean
): void {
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
  if (session.pendingData.size > 0 && (writes > 0 || creditReleased)) {
    // Yield between slices so background floods do not delay keystroke writes.
    schedulePendingDataFlush(session, writes > 0 ? PTY_BATCH_DRAIN_CONTINUE_MS : 0)
  }
}

export function flushPendingData(session: PtyIpcSession): void {
  session.flushTimer = null
  if (!session.ptyWindowHolders.hasAnyLiveWindow()) {
    resetDeliveryWithoutWindow(session)
    return
  }
  // Ordinary boot-window data is blocked in the queue; hidden-droppable entries still retire before renderer readiness.
  const settings = session.getSettings?.()
  const maxWrites = maxWritesForFlush(session)
  let writes = 0
  let sendFailed = false
  let round = session.pendingData.beginRound()
  let writesBeforeRound = 0
  let creditReleased = false
  session.pendingDataFlushActive = true
  session.pendingDataCreditReleasedDuringFlush = false
  try {
    while (
      !sendFailed &&
      (writes < PTY_BATCH_FLUSH_MAX_WRITES ||
        (writes < maxWrites &&
          session.rendererInFlightTotalChars < PTY_BATCH_LATE_FLUSH_MAX_IN_FLIGHT_CHARS))
    ) {
      const selection = session.pendingData.takeNext(round)
      if (selection) {
        const step = deliverSelection(session, selection, settings)
        sendFailed = step === 'send-failed'
        writes += step === 'sent' ? 1 : 0
        continue
      }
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
    }
  } finally {
    session.pendingDataFlushActive = false
    creditReleased = session.pendingDataCreditReleasedDuringFlush
    session.pendingDataCreditReleasedDuringFlush = false
    session.pendingData.endRound(round)
  }
  scheduleFlushOfRest(session, writes, sendFailed, creditReleased)
}
