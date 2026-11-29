// Who holds each bot chat's countdown: desktop windows (each a leased holder, renewed while it shows the
// chat or has a message unsent there) and older clients that can't say, which hold every chat; and each
// chat's epoch, bumped by anything that must stop a close already under way.
import {
  BOT_CHAT_AUTO_CLOSE_HOLD_LEASE_MS,
  BOT_CHAT_AUTO_CLOSE_HOLDERS_MAX
} from '../../shared/bots/bot-chat-auto-close'
import { clientMissesBotChatHolds } from '../../shared/bots/bot-chat-auto-close-capability'

export type BotChatHoldsClock = {
  now: () => number
  setTimer: (run: () => void, ms: number) => unknown
  clearTimer: (handle: unknown) => void
}

export class BotChatHolds {
  /** Each chat's holders and when their hold lapses. */
  private readonly holders = new Map<string, Map<string, number>>()
  private readonly leaseTimers = new Map<string, unknown>()
  private readonly epochs = new Map<string, number>()
  /** Connected clients that show chats but never hold them. */
  private readonly unaware = new Set<string>()

  constructor(private readonly clock: BotChatHoldsClock) {}

  epoch(key: string): number {
    return this.epochs.get(key) ?? 0
  }

  bump(key: string): void {
    this.epochs.set(key, this.epoch(key) + 1)
  }

  /** `holder` holds the chat (`on`, which also stops a close under way) or lets go. `lapsed` runs once
   *  every hold has lapsed without being let go (a closed or sleeping desktop). */
  hold(key: string, holder: string, on: boolean, lapsed: () => void): void {
    const holders = this.holders.get(key) ?? new Map<string, number>()
    if (!on) {
      holders.delete(holder)
      if (holders.size === 0) {
        this.holders.delete(key)
      }
      return
    }
    this.bump(key)
    holders.delete(holder)
    holders.set(holder, this.clock.now() + BOT_CHAT_AUTO_CLOSE_HOLD_LEASE_MS)
    // The newest holders stay; the oldest would lapse first anyway.
    for (const oldest of holders.keys()) {
      if (holders.size <= BOT_CHAT_AUTO_CLOSE_HOLDERS_MAX) {
        break
      }
      holders.delete(oldest)
    }
    this.holders.set(key, holders)
    this.watch(key, lapsed)
  }

  /** Held by any live holder but `except`, or (`byUnaware`) by an older client that can't say. */
  isHeld(key: string, except?: string, byUnaware = true): boolean {
    if (byUnaware && this.unaware.size > 0) {
      return true
    }
    const holders = this.holders.get(key)
    if (!holders) {
      return false
    }
    const now = this.clock.now()
    for (const [holder, until] of holders) {
      if (until <= now) {
        holders.delete(holder)
      }
    }
    if (holders.size === 0) {
      this.holders.delete(key)
      return false
    }
    return [...holders.keys()].some((holder) => holder !== except)
  }

  /** True when this is the first connected client that never holds. */
  clientConnected(connectionId: string, capabilities: readonly string[]): boolean {
    if (!clientMissesBotChatHolds(capabilities) || this.unaware.has(connectionId)) {
      return false
    }
    this.unaware.add(connectionId)
    return this.unaware.size === 1
  }

  /** True when the last connected client that never holds left. */
  clientDisconnected(connectionId: string): boolean {
    return this.unaware.delete(connectionId) && this.unaware.size === 0
  }

  dispose(): void {
    for (const timer of this.leaseTimers.values()) {
      this.clock.clearTimer(timer)
    }
    this.leaseTimers.clear()
    this.holders.clear()
  }

  private watch(key: string, lapsed: () => void): void {
    const existing = this.leaseTimers.get(key)
    if (existing !== undefined) {
      this.clock.clearTimer(existing)
    }
    const timer = this.clock.setTimer(() => {
      this.leaseTimers.delete(key)
      if (this.isHeld(key, undefined, false)) {
        this.watch(key, lapsed)
      } else {
        lapsed()
      }
    }, BOT_CHAT_AUTO_CLOSE_HOLD_LEASE_MS)
    this.leaseTimers.set(key, timer)
  }
}
