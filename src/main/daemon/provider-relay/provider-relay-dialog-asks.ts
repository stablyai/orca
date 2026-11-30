import type { ProviderRelayDialogSpec } from '../protocol/daemon-provider-relay-protocol'
import { isProviderRelayDialogAsk } from './provider-relay-keep-spec'

const MAX_TIMER_DELAY_MS = 2 ** 31 - 1

/** A held request's key: its JSON-RPC (or dialog) id, as the agent spelled it. */
export function rpcId(value: unknown): string | null {
  return typeof value === 'number' || typeof value === 'string'
    ? `j:${JSON.stringify(value)}`
    : null
}

/**
 * Asks in an agent's dialog envelope, and when each one's own `timeout` lets it go: the agent (Pi)
 * drops an ask it timed out without a word, so the daemon lets it go then too, never sooner.
 */
export class ProviderRelayDialogAsks {
  private readonly deadlines = new Map<string, number>()
  private timer: ReturnType<typeof setTimeout> | null = null

  /** `held`: the relay's held requests, `release` lets one go; `onExpire`: an ask's deadline passed
   *  (and it was let go), so a reader paused on the full table reads it again. */
  constructor(
    private readonly held: ReadonlyMap<string, unknown>,
    private readonly release: (key: string) => void,
    private readonly onExpire: () => void
  ) {}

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
        // Let go first, so the next timer is for a deadline still ahead.
        this.prune()
        this.onExpire()
        this.arm()
      },
      // Node runs a longer delay at once; a far deadline is armed again when this one fires.
      Math.min(MAX_TIMER_DELAY_MS, Math.max(0, next - now))
    )
    this.timer.unref?.()
  }

  /** False for a line that is no ask (a notice, or any other line): it is never held. */
  admit(
    dialogs: ProviderRelayDialogSpec,
    message: Record<string, unknown>,
    now = Date.now()
  ): boolean {
    if (!isProviderRelayDialogAsk(dialogs, message)) {
      return false
    }
    const held = rpcId(message.id)
    const { timeout } = message
    if (held && typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0) {
      this.deadlines.set(held, now + timeout)
      this.arm(now)
    } else if (held) {
      this.deadlines.delete(held)
    }
    return true
  }

  /** Lets go of held asks whose timeout has passed; deadlines of asks no longer held are dropped. */
  prune(now = Date.now()): void {
    for (const [key, at] of this.deadlines) {
      if (!this.held.has(key) || at <= now) {
        this.deadlines.delete(key)
        if (this.held.has(key)) {
          this.release(key)
        }
      }
    }
  }
}
