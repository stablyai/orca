import { OrcaRuntimeWithBindPtyIncarnationHandle } from '../identity/terminal-handle-bindings'
import {
  mergeDeferredReservedTypesByMailbox,
  type DeferredReservedTypesByMailbox
} from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-state'
import { StatuslessAgentDiscoveryRetries } from './statusless-agent-mail-readiness'
import type { PtyDeliveryHold } from './terminal-delivery-hold'
import { TUI_IDLE_QUIESCENCE_MS } from './terminal-idle-policy'

const DIALOG_HOLD_RECHECK_MS = 2000
type Reserved = DeferredReservedTypesByMailbox

/** When mail a terminal refused is offered to it again. */
export abstract class RuntimeTerminalDeliveryRecheck extends OrcaRuntimeWithBindPtyIncarnationHandle {
  protected readonly deliveryRecheckReservedByPtyId = new Map<string, Reserved | undefined>()
  protected readonly statuslessDiscoveryRetries = new StatuslessAgentDiscoveryRetries()
  private readonly deliveryTextWatchesByPtyId = new Map<string, () => void>()

  protected abstract hasDeliverableMailForPty(ptyId: string, reserved?: Reserved): boolean
  protected abstract ptyDeliveryHold(ptyId: string): PtyDeliveryHold
  protected abstract deliverPendingMessagesForPty(ptyId: string, reserved?: Reserved): void

  protected clearDeliveryRecheck(ptyId: string): void {
    const timer = this.deliveryRecheckTimersByPtyId.get(ptyId)
    if (timer) {
      clearTimeout(timer)
      this.deliveryRecheckTimersByPtyId.delete(ptyId)
    }
    this.stopDeliveryTextWatch(ptyId)
    this.deliveryRecheckReservedByPtyId.delete(ptyId)
    this.statuslessDiscoveryRetries.reset(ptyId)
  }

  private stopDeliveryTextWatch(ptyId: string): void {
    this.deliveryTextWatchesByPtyId.get(ptyId)?.()
    this.deliveryTextWatchesByPtyId.delete(ptyId)
  }

  /** For a pane only its own printing can ready. Each new text puts the one check off, so a turn's
   *  spinner runs none, and a settled screen waits for text without a timer. */
  protected armDeliveryRecheckOnQuietText(
    ptyId: string,
    screenSettled: boolean,
    reserved?: Reserved
  ): void {
    this.deliveryRecheckReservedByPtyId.set(
      ptyId,
      mergeDeferredReservedTypesByMailbox(this.deliveryRecheckReservedByPtyId.get(ptyId), reserved)
    )
    if (this.deliveryTextWatchesByPtyId.has(ptyId)) {
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const checkAfter = (delayMs: number): void => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const deferredReserved = this.deliveryRecheckReservedByPtyId.get(ptyId)
        this.stopDeliveryTextWatch(ptyId)
        this.deliveryRecheckReservedByPtyId.delete(ptyId)
        this.deliverPendingMessagesForPty(ptyId, deferredReserved)
      }, delayMs)
      timer.unref?.()
    }
    let textAt = this.ptysById.get(ptyId)?.lastTextOutputAt
    const unsubscribe = this.subscribeToTerminalData(ptyId, () => {
      const latestTextAt = this.ptysById.get(ptyId)?.lastTextOutputAt
      // A repeated title counts only while the screen was unreadable: it may read now.
      if (latestTextAt !== textAt || (!screenSettled && !timer)) {
        textAt = latestTextAt
        checkAfter(TUI_IDLE_QUIESCENCE_MS + 50)
      }
    })
    this.deliveryTextWatchesByPtyId.set(ptyId, () => {
      clearTimeout(timer)
      unsubscribe()
    })
    // As a tui-idle wait does: a reattached idle agent prints nothing, so ask for the paint that settles it.
    this.requestReattachedRepaint(ptyId)
    const quietAt = (textAt ?? this.readOutputClockAt(ptyId) ?? 0) + TUI_IDLE_QUIESCENCE_MS
    if (quietAt > Date.now()) {
      checkAfter(quietAt - Date.now() + 50)
    }
  }

  protected override armDeliveryRecheck(ptyId: string, reserved?: Reserved): void {
    const armed = this.deliveryRecheckTimersByPtyId.has(ptyId)
    // Refusal can lift without another edge (hook deadlines, foreground recognition), but only waiting work needs the retry.
    if (!armed && !this.hasDeliverableMailForPty(ptyId, reserved)) {
      return
    }
    const prior = this.deliveryRecheckReservedByPtyId.get(ptyId)
    this.deliveryRecheckReservedByPtyId.set(
      ptyId,
      mergeDeferredReservedTypesByMailbox(prior, reserved)
    )
    if (armed) {
      return
    }
    // As a tui-idle wait does: a reattached idle agent prints nothing, so ask for the paint that settles it.
    this.requestReattachedRepaint(ptyId)
    this.requestDeliveryProviderScreen(ptyId, () => this.deliverPendingMessagesForPty(ptyId))
    // Schedule just beyond the quiet window and re-arm from fresher output if still streaming.
    const outputAt = this.readOutputClockAt(ptyId)
    const quietRemainingMs =
      outputAt === null ? 0 : TUI_IDLE_QUIESCENCE_MS - (Date.now() - outputAt)
    // A dialog or draft lifts only when the user acts, so poll it slowly rather than at 20 Hz.
    const delay =
      this.ptyDeliveryHold(ptyId) !== null || quietRemainingMs <= 0
        ? DIALOG_HOLD_RECHECK_MS
        : quietRemainingMs + 50
    const timer = setTimeout(() => {
      this.deliveryRecheckTimersByPtyId.delete(ptyId)
      const deferredReserved = this.deliveryRecheckReservedByPtyId.get(ptyId)
      this.deliveryRecheckReservedByPtyId.delete(ptyId)
      // Delivery rechecks settlement first; the agent may have become busy again.
      this.deliverPendingMessagesForPty(ptyId, deferredReserved)
    }, delay)
    timer.unref?.()
    this.deliveryRecheckTimersByPtyId.set(ptyId, timer)
  }
}
