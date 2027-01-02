import {
  mergeDeferredReservedTypesByMailbox,
  type DeferredReservedTypesByMailbox
} from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-state'
import { isTransientSqliteContention } from '../../../sqlite/sqlite-read-failure'
import { StatuslessAgentDiscoveryRetries } from './statusless-agent-mail-readiness'
import type { PtyDeliveryHold } from './terminal-delivery-hold'
import { TUI_IDLE_QUIESCENCE_MS } from './terminal-idle-policy'

const DIALOG_HOLD_RECHECK_MS = 2000
// Nothing announces that a full disk has room again, or that a locked database is free.
const FAILED_WRITE_RETRY_MS = 30_000
type Reserved = DeferredReservedTypesByMailbox

type TerminalDeliveryRecheckHost = {
  readTextOutputAt(ptyId: string): number | null | undefined
  readOutputClockAt(ptyId: string): number | null
  subscribeToData(ptyId: string, listener: () => void): () => void
  requestRepaint(ptyId: string): void
  requestProviderScreen(ptyId: string, onScreen: () => void): void
  hasDeliverableMail(ptyId: string, reserved?: Reserved): boolean
  getHold(ptyId: string): PtyDeliveryHold
  deliver(ptyId: string, reserved?: Reserved): void
}

/** When mail a terminal refused is offered to it again. */
export class TerminalDeliveryRecheck {
  private readonly timersByPtyId = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly reservedByPtyId = new Map<string, Reserved | undefined>()
  private readonly textWatchesByPtyId = new Map<string, () => void>()
  private readonly failedWritePtyIds = new Set<string>()
  private failedWriteTimer: ReturnType<typeof setTimeout> | undefined
  private databaseLocked = false
  readonly discoveryRetries = new StatuslessAgentDiscoveryRetries()

  constructor(private readonly host: TerminalDeliveryRecheckHost) {}

  getReserved(ptyId: string): Reserved | undefined {
    return this.reservedByPtyId.get(ptyId)
  }

  clear(ptyId: string): void {
    const timer = this.timersByPtyId.get(ptyId)
    if (timer) {
      clearTimeout(timer)
      this.timersByPtyId.delete(ptyId)
    }
    this.stopTextWatch(ptyId)
    this.reservedByPtyId.delete(ptyId)
    this.discoveryRetries.reset(ptyId)
  }

  private stopTextWatch(ptyId: string): void {
    this.textWatchesByPtyId.get(ptyId)?.()
    this.textWatchesByPtyId.delete(ptyId)
  }

  /** For a pane only its own printing can ready. Each new text puts the one check off, so a turn's
   *  spinner runs none, and a settled screen waits for text without a timer. */
  armOnQuietText(ptyId: string, screenSettled: boolean, reserved?: Reserved): void {
    this.reservedByPtyId.set(
      ptyId,
      mergeDeferredReservedTypesByMailbox(this.reservedByPtyId.get(ptyId), reserved)
    )
    if (this.textWatchesByPtyId.has(ptyId)) {
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const checkAfter = (delayMs: number): void => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const deferredReserved = this.reservedByPtyId.get(ptyId)
        this.stopTextWatch(ptyId)
        this.reservedByPtyId.delete(ptyId)
        this.host.deliver(ptyId, deferredReserved)
      }, delayMs)
      timer.unref?.()
    }
    let textAt = this.host.readTextOutputAt(ptyId)
    const unsubscribe = this.host.subscribeToData(ptyId, () => {
      const latestTextAt = this.host.readTextOutputAt(ptyId)
      // A repeated title counts only while the screen was unreadable: it may read now.
      if (latestTextAt !== textAt || (!screenSettled && !timer)) {
        textAt = latestTextAt
        checkAfter(TUI_IDLE_QUIESCENCE_MS + 50)
      }
    })
    this.textWatchesByPtyId.set(ptyId, () => {
      clearTimeout(timer)
      unsubscribe()
    })
    // As a tui-idle wait does: a reattached idle agent prints nothing, so ask for the paint that settles it.
    this.host.requestRepaint(ptyId)
    const quietAt = (textAt ?? this.host.readOutputClockAt(ptyId) ?? 0) + TUI_IDLE_QUIESCENCE_MS
    if (quietAt > Date.now()) {
      checkAfter(quietAt - Date.now() + 50)
    }
  }

  /** Offers this terminal its mail again after the database could not record an offer. */
  retryFailedWrite(ptyId: string, error: unknown): void {
    console.warn('[orchestration] could not record mail for a terminal', ptyId, error)
    this.failedWritePtyIds.add(ptyId)
    this.databaseLocked ||= isTransientSqliteContention(error)
    this.failedWriteTimer ??= setTimeout(() => {
      this.failedWriteTimer = undefined
      this.databaseLocked = false
      const ptyIds = [...this.failedWritePtyIds]
      this.failedWritePtyIds.clear()
      ptyIds.forEach((ptyId) => this.host.deliver(ptyId))
    }, FAILED_WRITE_RETRY_MS)
    this.failedWriteTimer.unref?.()
  }

  /** Each write to a locked database blocks for seconds, so one failure puts off every terminal's. */
  waitsForLock(ptyId: string): boolean {
    if (this.databaseLocked) {
      this.failedWritePtyIds.add(ptyId)
    }
    return this.databaseLocked
  }

  arm(ptyId: string, reserved?: Reserved): void {
    const armed = this.timersByPtyId.has(ptyId)
    // Refusal can lift without another edge (hook deadlines, foreground recognition), but only waiting work needs the retry.
    if (!armed && !this.host.hasDeliverableMail(ptyId, reserved)) {
      return
    }
    const prior = this.reservedByPtyId.get(ptyId)
    this.reservedByPtyId.set(ptyId, mergeDeferredReservedTypesByMailbox(prior, reserved))
    if (armed) {
      return
    }
    // As a tui-idle wait does: a reattached idle agent prints nothing, so ask for the paint that settles it.
    this.host.requestRepaint(ptyId)
    this.host.requestProviderScreen(ptyId, () => this.host.deliver(ptyId))
    // Schedule just beyond the quiet window and re-arm from fresher output if still streaming.
    const outputAt = this.host.readOutputClockAt(ptyId)
    const quietRemainingMs =
      outputAt === null ? 0 : TUI_IDLE_QUIESCENCE_MS - (Date.now() - outputAt)
    // A dialog or draft lifts only when the user acts, so poll it slowly rather than at 20 Hz.
    const delay =
      this.host.getHold(ptyId) !== null || quietRemainingMs <= 0
        ? DIALOG_HOLD_RECHECK_MS
        : quietRemainingMs + 50
    const timer = setTimeout(() => {
      this.timersByPtyId.delete(ptyId)
      const deferredReserved = this.reservedByPtyId.get(ptyId)
      this.reservedByPtyId.delete(ptyId)
      // Delivery rechecks settlement first; the agent may have become busy again.
      this.host.deliver(ptyId, deferredReserved)
    }, delay)
    timer.unref?.()
    this.timersByPtyId.set(ptyId, timer)
  }
}
