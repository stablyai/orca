import type { OrchestrationDb } from '../db/orchestration-db'
import {
  selectOrchestrationPointerBatch,
  type OrchestrationMessageWaiter
} from './terminal-pointer/mailbox-pointer-eligibility'
import type { MailboxWakePolicy } from '../../../../shared/orchestration/mailbox/mailbox-wake-policy'
import type { MessageRow } from '../db/orchestration-records'
import { decideMailboxWake } from './mailbox-wake-gate'

type Window = {
  deadlineAtMs: number
  fired: boolean
  ids: Set<string>
  timer: ReturnType<typeof setTimeout>
}

/** One timer per mailbox across the chat, terminal and sleeping-owner lanes. Expiry
 * re-enters normal delivery: never retain message payloads or send to a stale owner. */
export class MailboxWakeScheduler {
  private readonly waiting = new Map<string, Window>()

  constructor(
    private readonly deps: {
      policyFor: (mailboxHandle: string) => MailboxWakePolicy | undefined
      redrive: (mailboxHandle: string) => void | Promise<void>
    }
  ) {}

  holdsSleeper(
    mailboxHandle: string,
    deps: {
      db: () => OrchestrationDb | null
      waiters: (handle: string) => ReadonlySet<OrchestrationMessageWaiter> | undefined
    },
    reservedTypes?: ReadonlySet<string>
  ): boolean {
    const policy = this.policyFor(mailboxHandle)
    if (!policy) {
      return false
    }
    const db = deps.db()
    if (!db) {
      return true
    }
    const { messages } = selectOrchestrationPointerBatch({
      db,
      mailboxHandle,
      waiters: deps.waiters(mailboxHandle),
      reservedTypes
    })
    return this.holds(mailboxHandle, policy, messages) || messages.length === 0
  }

  holdsTerminal(handle: string, messages: readonly MessageRow[]): boolean {
    return this.holds(handle, messages.length ? this.policyFor(handle) : undefined, messages)
  }

  policyFor(handle: string): MailboxWakePolicy | undefined {
    return handle.startsWith('dispatch:') ? undefined : this.deps.policyFor(handle)
  }

  holds(
    handle: string,
    policy: MailboxWakePolicy | undefined,
    messages: readonly MessageRow[]
  ): boolean {
    const nowMs = Date.now()
    const decision = decideMailboxWake({ mailboxHandle: handle, policy, messages, nowMs })
    const active = this.waiting.get(handle)
    if (!policy || decision.kind === 'default' || decision.kind === 'empty') {
      this.end(handle)
      return false
    }

    // A check may consume only the oldest member. Keep the original deadline and
    // remember its release through a sleeping-owner prepare or async PTY probe.
    const overlaps = active && messages.some((m) => active.ids.has(m.id))
    if (overlaps && active.fired) {
      return false
    }
    if (decision.kind === 'wake' && decision.reason !== 'deadline') {
      this.end(handle)
      return false
    }
    if (overlaps && decision.kind === 'wait' && active.deadlineAtMs <= decision.deadlineAtMs) {
      active.ids = new Set(messages.map((m) => m.id))
      if (active.deadlineAtMs <= nowMs) {
        this.release(handle, active, policy.wakeDeadlineMs)
        return false
      }
      return true
    }

    this.end(handle)
    const deadlineAtMs = decision.kind === 'wait' ? decision.deadlineAtMs : nowMs
    const window: Window = {
      deadlineAtMs,
      fired: false,
      ids: new Set(messages.map((m) => m.id)),
      timer: setTimeout(() => {
        if (this.waiting.get(handle) === window) {
          // The monotonic timer may expire while the wall clock is still behind.
          this.release(handle, window, policy.wakeDeadlineMs)
          void this.redrive(handle)
        }
      }, deadlineAtMs - nowMs)
    }
    window.timer.unref?.()
    this.waiting.set(handle, window)
    if (decision.kind === 'wake') {
      this.release(handle, window, policy.wakeDeadlineMs)
      return false
    }
    return true
  }

  private release(handle: string, window: Window, ttl: number): void {
    clearTimeout(window.timer)
    window.fired = true
    // Bounded cleanup even if the recipient vanished. This timer sends nothing.
    window.timer = setTimeout(() => {
      if (this.waiting.get(handle) === window) {
        this.end(handle)
      }
    }, ttl)
    window.timer.unref?.()
  }

  private async redrive(handle: string): Promise<void> {
    try {
      await this.deps.redrive(handle)
    } catch {
      // Mail remains durable for the next owner or explicit check.
    }
  }

  end(handle: string): void {
    const window = this.waiting.get(handle)
    if (window) {
      clearTimeout(window.timer)
      this.waiting.delete(handle)
    }
  }

  clear(): void {
    for (const handle of this.waiting.keys()) {
      this.end(handle)
    }
  }
}
