import type { ProviderRelayDialogSpec } from '../protocol/daemon-provider-relay-protocol'
import { isProviderRelayDialogAsk } from './provider-relay-keep-spec'
import { mayHideKey } from './provider-relay-line-keys'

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
  /** The earliest deadline, so output before it never visits the asks. */
  private next = Number.POSITIVE_INFINITY

  /** `held`: the relay's held requests, `release` lets one go; `onExpire`: an ask's deadline passed
   *  (and it was let go), so a reader paused on the full table reads it again. */
  constructor(
    private readonly held: ReadonlyMap<string, unknown>,
    private readonly release: (key: string) => void,
    private readonly onExpire: () => void
  ) {}

  /** From a line's complete leading envelope: an ask, not a notice (a status, a title), which has
   *  an id and a method too and is never held. */
  static asks(dialogs: ProviderRelayDialogSpec, type: unknown, method: string, id: unknown) {
    return id !== undefined && type === dialogs.request && dialogs.methods.includes(method)
  }

  /** A line whose envelope can't be read: false when it names none of the asked methods. */
  static mayAsk(dialogs: ProviderRelayDialogSpec, line: string): boolean {
    return dialogs.methods.some((method) => line.includes(`"${method}"`)) || mayHideKey(line)
  }

  /** A client line that may answer an ask (any line, outside an envelope): never parsed if not. */
  static mayAnswer(dialogs: ProviderRelayDialogSpec | null, line: string): boolean {
    return !dialogs || line.includes(`"${dialogs.answer}"`) || mayHideKey(line)
  }

  /** The agent ended: none of its asks expires any more. */
  clear(): void {
    this.deadlines.clear()
    this.arm()
  }

  /** A held ask was answered or let go: its deadline no longer runs. */
  forget(key: string): void {
    if (this.deadlines.delete(key)) {
      this.arm()
    }
  }

  /** One timer per relay, for its earliest deadline. */
  private arm(now = Date.now()): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.deadlines.size === 0) {
      this.next = Number.POSITIVE_INFINITY
      return
    }
    this.next = Math.min(...this.deadlines.values())
    this.timer = setTimeout(
      () => {
        this.timer = null
        this.prune()
        this.onExpire()
        if (!this.timer) {
          this.arm()
        }
      },
      Math.max(0, this.next - now)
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
    if (held && typeof timeout === 'number' && timeout > 0) {
      // As in the agent's own timer: Node runs a delay past its limit after 1 ms.
      this.deadlines.set(held, now + (timeout > MAX_TIMER_DELAY_MS ? 1 : timeout))
      this.arm(now)
    } else if (held) {
      this.forget(held)
    }
    return true
  }

  /** Lets go of held asks whose timeout has passed. */
  prune(now = Date.now()): void {
    if (now < this.next) {
      return
    }
    for (const [key, at] of this.deadlines) {
      if (at <= now) {
        this.deadlines.delete(key)
        if (this.held.has(key)) {
          this.release(key)
        }
      }
    }
    this.arm(now)
  }
}
