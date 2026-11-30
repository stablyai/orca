import type { ProviderRelayDialogSpec } from '../protocol/daemon-provider-relay-protocol'
import { isProviderRelayDialogAsk } from './provider-relay-keep-spec'

/**
 * Asks in an agent's dialog envelope, and when each one's own `timeout` lets it go: the agent (Pi)
 * drops an ask it timed out without a word, so the daemon lets it go then too, never sooner.
 */
export class ProviderRelayDialogAsks {
  private readonly deadlines = new Map<string, number>()
  private timer: ReturnType<typeof setTimeout> | null = null

  /** `onExpire`: an ask's deadline passed, so a reader paused on the full table reads it again. */
  constructor(private readonly onExpire: () => void = () => {}) {}

  /** The agent ended: none of its asks expires any more. */
  clear(): void {
    this.deadlines.clear()
    this.arm()
  }

  /** One timer per relay, for its earliest deadline. */
  private arm(now = Date.now()): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.deadlines.size === 0) {
      return
    }
    const next = Math.min(...this.deadlines.values())
    this.timer = setTimeout(
      () => {
        this.timer = null
        this.onExpire()
        this.arm()
      },
      Math.max(0, next - now)
    )
    this.timer.unref?.()
  }

  /** False for a line that is no ask (a notice, or any other line): it is never held. */
  admit(
    dialogs: ProviderRelayDialogSpec,
    message: Record<string, unknown>,
    key: (id: unknown) => string | null,
    now = Date.now()
  ): boolean {
    if (!isProviderRelayDialogAsk(dialogs, message)) {
      return false
    }
    const held = key(message.id)
    const { timeout } = message
    if (held && typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0) {
      this.deadlines.set(held, now + timeout)
      this.arm(now)
    } else if (held) {
      this.deadlines.delete(held)
    }
    return true
  }

  /** Held asks whose timeout has passed; deadlines of asks no longer held are dropped. */
  expired(held: ReadonlyMap<string, unknown>, now = Date.now()): string[] {
    const expired: string[] = []
    for (const [key, at] of this.deadlines) {
      if (!held.has(key) || at <= now) {
        this.deadlines.delete(key)
        if (held.has(key)) {
          expired.push(key)
        }
      }
    }
    return expired
  }
}
