import { redactPtyIdForDiagnostics } from '../../../../shared/terminal/pty/diagnostics/pty-delivery-diagnostics'
import {
  isTerminalInputTooLarge,
  TERMINAL_INPUT_MAX_BYTES
} from '../../../../shared/terminal/input/terminal-input'
import { isTerminalInputPaused } from '../../../runtime/terminal/input/terminal-input-admission'
import type { PtyIpcSession, PtyRendererDelivery } from '../session'
import { ptyOwnership } from '../provider/ownership-state'
import { tryGetProviderForPty } from '../provider/registry'
import { clearDeliveryResyncProbeForSlot } from './accounting'
import {
  clearDispatcherReadyWatchdogForSlot,
  clearFlushTimerIfIdle,
  invalidatePendingPtyDrainClassification
} from './flush'
import { detachPtyHiddenGateStateForWindowMove } from './pty-hidden-delivery-gate'
import {
  isPtyRendererWindowLive,
  isPtyWindowSlotLive,
  type HeldInputRefusalReason,
  type HeldInputRefusedNotice,
  type MovePtyToWindowOptions,
  type PtyWindowDeliverySlot
} from './pty-window-holder'
import {
  activeRendererPtys,
  rendererVisibilityKnownPtys,
  visibleRendererPtys
} from './visibility-state'
import {
  collectPtysHeldBySlot,
  notifyCreditReleased,
  settlePendingSerializeRequestsForSlot
} from './lifecycle-reset'

/** Releases the outgoing slot's credit, accounting, and view marks for one detached PTY. */
export function detachPtyFromSlot(
  session: PtyIpcSession,
  id: string,
  previousSlot: PtyWindowDeliverySlot | null,
  reason = 'window-move',
  hasNextSlot = true
): number {
  let releasedInFlight = 0
  if (previousSlot) {
    previousSlot.pendingHiddenOutputActivity?.delete(id)
    const prevAccounting = previousSlot.deliveryAccountingByPty.get(id)
    if (prevAccounting) {
      releasedInFlight = Math.max(0, prevAccounting.sentChars - prevAccounting.ackedChars)
      previousSlot.deliveryAccountingByPty.delete(id)
      if (releasedInFlight > 0) {
        previousSlot.inFlightTotalChars = Math.max(
          0,
          previousSlot.inFlightTotalChars - releasedInFlight
        )
        session.rendererInFlightTotalChars = Math.max(
          0,
          session.rendererInFlightTotalChars - releasedInFlight
        )
        tryGetProviderForPty(id)?.acknowledgeDataEvent(id, releasedInFlight)
      }
    }
    if (isPtyWindowSlotLive(previousSlot)) {
      try {
        previousSlot.webContents.send('pty:detached', { id })
      } catch {
        // A disposing window needs no detach notice.
      }
    }
  }
  activeRendererPtys.delete(id)
  visibleRendererPtys.delete(id)
  rendererVisibilityKnownPtys.delete(id)
  detachPtyHiddenGateStateForWindowMove(id)
  // Without a live receiver, skip foreground resync so hidden daemon PTYs stay backgrounded on close.
  if (hasNextSlot) {
    session.syncPtyBackgroundedDelivery(id, reason)
    invalidatePendingPtyDrainClassification(session, id, !session.pendingDataFlushActive)
  }
  return releasedInFlight
}

/** Rebinds the default (main) window slot, detaching only the PTYs the previous default held. */
export function setDefaultPtyWindow(
  session: PtyIpcSession,
  window: PtyRendererDelivery | null | undefined
): PtyWindowDeliverySlot | null {
  const previousSlot = session.ptyWindowHolders.getDefaultSlot()
  const nextWindow = window && isPtyRendererWindowLive(window) ? window : null
  if (!nextWindow && !previousSlot) {
    return null
  }
  if (nextWindow && previousSlot && previousSlot.window === nextWindow) {
    return previousSlot
  }
  const affectedPtys = previousSlot ? collectPtysHeldBySlot(session, previousSlot) : null
  const nextSlot = session.ptyWindowHolders.setDefaultWindow(nextWindow)
  if (nextSlot && !nextSlot.dispatcherReady && !nextSlot.dispatcherReadyWatchdogTimer) {
    session.armDispatcherReadyWatchdog(nextSlot)
  }
  if (previousSlot && previousSlot !== nextSlot) {
    settlePendingSerializeRequestsForSlot(session, previousSlot)
    clearDeliveryResyncProbeForSlot(previousSlot)
    clearDispatcherReadyWatchdogForSlot(previousSlot)
    let releasedTotal = 0
    const hasNextSlot = nextSlot !== null
    if (affectedPtys) {
      for (const id of affectedPtys) {
        releasedTotal += detachPtyFromSlot(
          session,
          id,
          previousSlot,
          'default-window-change',
          hasNextSlot
        )
        if (!nextSlot) {
          session.producerFlowControl.release(id)
          session.deletePendingPtyData(id)
          session.pendingOverflowMarkedPtys.delete(id)
          session.rendererDeliveryRestoreNeededPtys.delete(id)
        }
      }
    }
    if (releasedTotal > 0) {
      notifyCreditReleased(session)
    }
    clearFlushTimerIfIdle(session)
  }
  return nextSlot
}

function classifyHeldInputRefusal(
  session: PtyIpcSession,
  id: string,
  heldInput: string,
  error?: unknown
): HeldInputRefusalReason {
  if (error !== undefined) {
    return 'write_error'
  }
  if (!ptyOwnership.has(id) || !tryGetProviderForPty(id)) {
    return 'provider_unavailable'
  }
  if (session.runtime && isTerminalInputPaused(session.runtime, id, 'desktop')) {
    return 'input_paused'
  }
  if (heldInput.length > TERMINAL_INPUT_MAX_BYTES || isTerminalInputTooLarge(heldInput)) {
    return 'too_large'
  }
  return 'write_refused'
}

function reportHeldInputRefused(
  session: PtyIpcSession,
  id: string,
  heldInput: string,
  previousSlot: PtyWindowDeliverySlot | null,
  nextSlot: PtyWindowDeliverySlot | null,
  onHeldInputRefused?: (notice: HeldInputRefusedNotice) => void,
  error?: unknown
): void {
  const reason = classifyHeldInputRefusal(session, id, heldInput, error)
  const notice: HeldInputRefusedNotice = { id, chars: heldInput.length, reason }
  console.warn('[pty] held input write refused during window move', {
    id: redactPtyIdForDiagnostics(id),
    chars: notice.chars,
    reason,
    ...(error !== undefined
      ? { error: error instanceof Error ? error.message : String(error) }
      : {})
  })
  const notifySlot = isPtyWindowSlotLive(previousSlot)
    ? previousSlot
    : isPtyWindowSlotLive(nextSlot)
      ? nextSlot
      : null
  if (notifySlot) {
    try {
      notifySlot.webContents.send('pty:heldInputRefused', notice)
    } catch {
      // A disposing window cannot receive the refusal notice.
    }
  }
  onHeldInputRefused?.(notice)
}

function writeHeldInputAfterMove(
  session: PtyIpcSession,
  ptyId: string,
  heldInput: string,
  previousSlot: PtyWindowDeliverySlot | null,
  nextSlot: PtyWindowDeliverySlot | null,
  onHeldInputRefused?: (notice: HeldInputRefusedNotice) => void
): void {
  const report = (error?: unknown): void =>
    reportHeldInputRefused(
      session,
      ptyId,
      heldInput,
      previousSlot,
      nextSlot,
      onHeldInputRefused,
      error
    )
  const runWrite = (): boolean | Promise<boolean> =>
    session.writePtyInput({ id: ptyId, data: heldInput, inputKind: 'driving' })
  const trackTail = (tail: Promise<void>): void => {
    session.pendingHeldInputWriteByPty.set(ptyId, tail)
    void tail.finally(() => {
      if (session.pendingHeldInputWriteByPty.get(ptyId) === tail) {
        session.pendingHeldInputWriteByPty.delete(ptyId)
      }
    })
  }

  // Small held input writes synchronously. Large pastes yield during UTF-8 measurement and 16 KiB
  // chunking to avoid stalling the main thread; chaining here keeps new-window writes ordered behind them.
  const priorTail = session.pendingHeldInputWriteByPty.get(ptyId)
  if (!priorTail) {
    let result: boolean | Promise<boolean>
    try {
      result = runWrite()
    } catch (error) {
      report(error)
      return
    }
    if (typeof result === 'boolean') {
      if (!result) {
        report()
      }
      return
    }
    trackTail(
      result.then(
        (accepted) => {
          if (!accepted) {
            report()
          }
        },
        (error) => report(error)
      )
    )
    return
  }

  trackTail(
    priorTail.then(async () => {
      try {
        if (!(await runWrite())) {
          report()
        }
      } catch (error) {
        report(error)
      }
    })
  )
}

/** Moves a PTY to targetWindow (or main when null) using attach-before-detach ordering. */
export function movePtyToWindow(
  session: PtyIpcSession,
  ptyId: string,
  targetWindow: PtyRendererDelivery | null,
  options?: MovePtyToWindowOptions
): boolean {
  let detachedFromSlot: PtyWindowDeliverySlot | null = null
  let attachedToSlot: PtyWindowDeliverySlot | null = null
  const moved = session.ptyWindowHolders.movePty(
    ptyId,
    targetWindow,
    (id, previousSlot, nextSlot) => {
      detachedFromSlot = previousSlot
      attachedToSlot = nextSlot
      if (!nextSlot.dispatcherReady && !nextSlot.dispatcherReadyWatchdogTimer) {
        session.armDispatcherReadyWatchdog(nextSlot)
      }
      const releasedInFlight = detachPtyFromSlot(session, id, previousSlot, 'window-move', true)
      if (releasedInFlight > 0) {
        notifyCreditReleased(session)
      }
    }
  )
  if (moved && options?.heldInput) {
    attachedToSlot ??= session.ptyWindowHolders.resolveLiveSlot(ptyId)
    writeHeldInputAfterMove(
      session,
      ptyId,
      options.heldInput,
      detachedFromSlot,
      attachedToSlot,
      options.onHeldInputRefused
    )
  }
  return moved
}
