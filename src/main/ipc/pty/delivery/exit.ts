import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { isCurrentPtyExit, ptyIncarnationById } from '../provider/ownership-state'
import { localProviderGeneration, resolvePtyExecutionHost } from '../provider/registry'
import {
  interactiveOutputCharsByPty,
  lastInputAtByPty,
  SYNTHETIC_KILL_EXIT_DUPLICATE_WINDOW_MS
} from './visibility-state'
import { allocatePtyLifecycleSequence } from '../host-env/types'
import { makePtyDataPayload, sendPtyDataToRenderer } from './payload'
import { makeDroppedOutputPayload } from './pending'
import { pendingPtyDataText } from './pending-pty-chunks'
import { getRendererInFlightCharsForPty } from './accounting'
import { clearFlushTimerIfIdle } from './flush'
import type { PtyIpcSession } from '../session'
import { windowHearsPty } from '../../../runtime/client/events/window-relay-guard'
import { isReplacedIntentionalStop } from '../../../runtime/terminal/stop/terminal-intentional-stops'

export function rememberSyntheticKillExit(
  session: PtyIpcSession,
  id: string,
  incarnationId?: string
): void {
  if (!isCurrentPtyExit({ id, incarnationId })) {
    return
  }
  const existing = session.syntheticKillExitPtyIds.get(id)
  if (existing) {
    clearTimeout(existing.cleanupTimer)
  }
  // Only the same incarnation's late exit duplicates the synthetic renderer notification.
  const cleanupTimer = setTimeout(() => {
    session.syntheticKillExitPtyIds.delete(id)
  }, SYNTHETIC_KILL_EXIT_DUPLICATE_WINDOW_MS)
  cleanupTimer.unref?.()
  session.syntheticKillExitPtyIds.set(id, {
    cleanupTimer,
    incarnationId,
    generation: localProviderGeneration
  })
}

export function rememberRetiredRejectedPty(session: PtyIpcSession, id: string): void {
  const existing = session.retiredRejectedPtyIds.get(id)
  if (existing) {
    clearTimeout(existing)
  }
  const cleanupTimer = setTimeout(() => {
    session.retiredRejectedPtyIds.delete(id)
  }, SYNTHETIC_KILL_EXIT_DUPLICATE_WINDOW_MS)
  cleanupTimer.unref?.()
  session.retiredRejectedPtyIds.set(id, cleanupTimer)
}

export function consumeSyntheticKillExit(
  session: PtyIpcSession,
  id: string,
  incarnationId?: string
): boolean {
  const pending = session.syntheticKillExitPtyIds.get(id)
  if (
    !pending ||
    pending.generation !== localProviderGeneration ||
    pending.incarnationId !== incarnationId
  ) {
    return false
  }
  clearTimeout(pending.cleanupTimer)
  session.syntheticKillExitPtyIds.delete(id)
  return true
}

function preparePtyExitForRenderer(
  session: PtyIpcSession,
  payload: { id: string; code: number; incarnationId?: string }
): (() => void) | null {
  const slot = session.ptyWindowHolders.resolveLiveSlot(payload.id)
  if (!slot) {
    session.pendingData.delete(payload.id)
    clearFlushTimerIfIdle(session)
    return () => {}
  }
  if (session.rendererExitingPtyIds.has(payload.id)) {
    return null
  }
  session.rendererExitingPtyIds.add(payload.id)
  let released = false
  const release = (): void => {
    if (released) {
      return
    }
    released = true
    session.rendererExitingPtyIds.delete(payload.id)
  }
  try {
    if (!session.rendererCreditBeforeExitByPty.has(payload.id)) {
      session.rendererCreditBeforeExitByPty.set(
        payload.id,
        getRendererInFlightCharsForPty(session, payload.id, slot) > 0
      )
    }
    // Flush before pty:exit tears down the renderer terminal and loses remaining output.
    const remaining = session.pendingData.delete(payload.id)
    clearFlushTimerIfIdle(session)
    if (remaining) {
      if (remaining.droppedOutput === true) {
        // Preserve the drop flag even when only salvaged query bytes remain.
        sendPtyDataToRenderer(
          session,
          payload.id,
          makeDroppedOutputPayload(payload.id, remaining),
          slot
        )
      } else {
        sendPtyDataToRenderer(
          session,
          payload.id,
          makePtyDataPayload(
            payload.id,
            pendingPtyDataText(remaining),
            remaining.startSeq,
            remaining.containsBackgroundOutput,
            remaining.rawLength,
            remaining.transformed,
            remaining.startEscapeBoundary
          ),
          slot
        )
      }
    }
    return release
  } catch (error) {
    release()
    throw error
  }
}

function finalizePtyExitForRenderer(
  session: PtyIpcSession,
  payload: { id: string; code: number; incarnationId?: string; hostLost?: true }
): void {
  const slot = session.ptyWindowHolders.resolveLiveSlot(payload.id)
  const hadReleasableRendererCredit =
    session.rendererCreditBeforeExitByPty.get(payload.id) ??
    getRendererInFlightCharsForPty(session, payload.id, slot) > 0
  session.rendererCreditBeforeExitByPty.delete(payload.id)
  // Release pause bookkeeping so reused IDs cannot inherit it.
  session.producerFlowControl.release(payload.id)
  session.pendingOverflowMarkedPtys.delete(payload.id)
  session.rendererDeliveryRestoreNeededPtys.delete(payload.id)
  lastInputAtByPty.delete(payload.id)
  interactiveOutputCharsByPty.delete(payload.id)
  // Renderer resets cumulative ACKs on exit; clear every window's accounting so reused IDs restart at zero.
  let releasedRendererCredit = 0
  session.ptyWindowHolders.forEachSlot((windowSlot) => {
    windowSlot.pendingHiddenOutputActivity?.delete(payload.id)
    const accounting = windowSlot.deliveryAccountingByPty.get(payload.id)
    if (accounting) {
      const inFlight = Math.max(0, accounting.sentChars - accounting.ackedChars)
      windowSlot.inFlightTotalChars = Math.max(0, windowSlot.inFlightTotalChars - inFlight)
      releasedRendererCredit += inFlight
      windowSlot.deliveryAccountingByPty.delete(payload.id)
    }
  })
  session.rendererInFlightTotalChars = Math.max(
    0,
    session.rendererInFlightTotalChars - releasedRendererCredit
  )
  if (hadReleasableRendererCredit || releasedRendererCredit > 0) {
    if (session.pendingDataFlushActive) {
      // Coalesce credit-release wakeups into this round's single continuation.
      const reactivatedBlocked = session.pendingData.reactivateBlocked()
      session.pendingDataCreditReleasedDuringFlush ||= reactivatedBlocked
    } else {
      session.schedulePendingDataAfterCreditReport(true)
    }
  }
  const intentionalStops =
    session.runtime?.intentionalPtyStops?.claimExit(payload.id, payload.incarnationId) ?? []
  try {
    if (slot) {
      slot.webContents.send('pty:exit', {
        ...payload,
        hostId: resolvePtyExecutionHost(payload.id),
        ...(intentionalStops.includes('reversible') ? { preserveRendererBinding: true } : {}),
        ...(isReplacedIntentionalStop(intentionalStops) ? { replacedByRestart: true } : {})
      })
    }
  } finally {
    if (isCurrentPtyExit(payload)) {
      session.runtime?.windowOwnership?.unbindPty(payload.id)
      session.ptyWindowHolders.clearHolder(payload.id)
    }
  }
}

export function sendPtyExitToRenderer(
  session: PtyIpcSession,
  payload: { id: string; code: number; incarnationId?: string; hostLost?: true }
): void {
  if (!isCurrentPtyExit(payload)) {
    return
  }
  session.inputQueue.delete(payload.id)
  session.announcedSpawnedIncarnationByPty.delete(payload.id)
  session.pendingDataDropWarnedPtys.delete(payload.id)
  session.options?.onPtyExit?.(payload.id, allocatePtyLifecycleSequence())
  if (!windowHearsPty(payload.id)) {
    return
  }
  const release = preparePtyExitForRenderer(session, payload)
  if (!release) {
    return
  }
  try {
    finalizePtyExitForRenderer(session, payload)
  } finally {
    release()
  }
}

export function sendPtySpawnedToRenderer(session: PtyIpcSession, id: string): void {
  // Debug-build guard for missed bindPty call sites (§5.6).
  if (
    session.runtime?.windowOwnership &&
    !getAppEnvironment().isPackaged() &&
    !session.runtime.windowOwnership.hasPtyBinding(id)
  ) {
    const knownWorktree = session.runtime.getKnownWorktreeIdForPty?.(id)
    if (knownWorktree) {
      console.error(
        `[window-ownership] PTY "${id}" has known workspace "${knownWorktree}" but no bindPty entry before pty:spawned`
      )
    }
  }
  const slot = session.ptyWindowHolders.resolveLiveSlot(id)
  if (slot && windowHearsPty(id)) {
    const incarnationId = ptyIncarnationById.get(id)
    slot.webContents.send('pty:spawned', {
      id,
      incarnationId,
      hostId: resolvePtyExecutionHost(id)
    })
    if (incarnationId !== undefined) {
      session.announcedSpawnedIncarnationByPty.set(id, {
        webContents: slot.webContents,
        lifecycleResetCount: session.rendererLifecycleResetCount,
        incarnationId
      })
    }
  }
}

function hasAnnouncedPtySpawnToRenderer(
  session: PtyIpcSession,
  id: string,
  incarnationId?: string
): boolean {
  const slot = session.ptyWindowHolders.resolveLiveSlot(id)
  if (!slot) {
    return false
  }
  const effectiveIncarnationId = incarnationId ?? ptyIncarnationById.get(id)
  if (effectiveIncarnationId === undefined) {
    return false
  }
  const announced = session.announcedSpawnedIncarnationByPty.get(id)
  return (
    announced !== undefined &&
    announced.webContents === slot.webContents &&
    announced.lifecycleResetCount === session.rendererLifecycleResetCount &&
    announced.incarnationId === effectiveIncarnationId
  )
}

export function sendAdoptedPtySpawnedToRenderer(
  session: PtyIpcSession,
  result: { id: string; incarnationId?: string }
): void {
  if (hasAnnouncedPtySpawnToRenderer(session, result.id, result.incarnationId)) {
    return
  }
  session.sendPtySpawnedToRenderer(result.id)
}
