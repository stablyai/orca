import { ORCHESTRATION_MESSAGE_WAIT_DEFAULT_TIMEOUT_MS } from '../../../../shared/orchestration/mailbox/orchestration-message-wait-timeout'
import { ORCHESTRATION_POINTER_WAITER_GRACE_MS } from '../../../../shared/orchestration/mailbox/orchestration-pointer-waiter-grace'

import type { MailboxDeliveryBatch } from '../db/messages/role-mailbox-delivery'

/** One notification: consuming checks it wakes share the batch the first of them takes. */
export class MessageWake {
  private readonly taken = new Map<string, MailboxDeliveryBatch>()
  private readonly claimed = new Map<string, MailboxDeliveryBatch>()

  claim(mailboxKey: string, select: () => MailboxDeliveryBatch | undefined) {
    const previous = this.taken.get(mailboxKey) ?? this.claimed.get(mailboxKey)
    if (previous) {
      return previous
    }
    const batch = select()
    if (batch) {
      this.claimed.set(mailboxKey, batch)
    }
    return batch
  }

  final(mailboxKey: string) {
    const batch = this.taken.get(mailboxKey)
    return batch && { ...batch, replayed: true }
  }

  share(mailboxKey: string, take: () => MailboxDeliveryBatch | undefined) {
    const shared = this.taken.get(mailboxKey)
    if (shared) {
      return { ...shared, replayed: true }
    }
    const batch = take()
    if (batch) {
      this.taken.set(mailboxKey, batch)
    }
    return batch
  }
}

/** A notified wait resolves with its notification's wake. */
export type MessageWaitResult = MessageWake | 'timed_out' | 'cancelled'

export type RuntimeMessageWaiter = {
  handle: string
  typeFilter: string[] | undefined
  resolve: (result: MessageWaitResult) => void
  timeout: NodeJS.Timeout | null
  abortCleanup: (() => void) | null
}

export class RuntimeMessageWaiters {
  private readonly waitersByHandle = new Map<string, Set<RuntimeMessageWaiter>>()

  private readonly waitEndedListeners = new Set<(handle: string) => void>()

  private readonly unfilteredWaitEndedAt = new Map<string, number>()

  /** Ms of grace left after a handle's last unfiltered wait ended, so a re-arming check keeps its mail. */
  unfilteredWaitGraceRemainingMs(handle: string): number {
    const endedAt = this.unfilteredWaitEndedAt.get(handle)
    if (endedAt === undefined) {
      return 0
    }
    const remaining = ORCHESTRATION_POINTER_WAITER_GRACE_MS - (performance.now() - endedAt)
    if (remaining <= 0) {
      this.unfilteredWaitEndedAt.delete(handle)
      return 0
    }
    return Math.min(remaining, ORCHESTRATION_POINTER_WAITER_GRACE_MS)
  }

  /** Hears a handle's last wait end with nothing delivered: it timed out or was cancelled. */
  onWaitEnded(listener: (handle: string) => void): void {
    this.waitEndedListeners.add(listener)
  }

  notifyRouted(handle: string, types: readonly string[]): void {
    if (types.length === 0) {
      return
    }
    const waiters = [...(this.waitersByHandle.get(handle) ?? [])]
    if (waiters.length === 0) {
      return
    }
    queueMicrotask(() => {
      const liveWaiters = this.waitersByHandle.get(handle)
      this.resolveNotified(
        waiters.filter(
          (waiter) =>
            liveWaiters?.has(waiter) &&
            (!waiter.typeFilter || types.some((type) => waiter.typeFilter?.includes(type)))
        )
      )
    })
  }

  wait(
    handle: string,
    options?: {
      typeFilter?: string[]
      timeoutMs?: number
      signal?: AbortSignal
    }
  ): Promise<MessageWaitResult> {
    return new Promise((resolve) => {
      const waiter: RuntimeMessageWaiter = {
        handle,
        typeFilter: options?.typeFilter,
        resolve,
        timeout: null,
        abortCleanup: null
      }
      const signal = options?.signal
      const onAbort = (): void => {
        this.remove(waiter, 'cancelled')
        resolve('cancelled')
      }
      if (signal) {
        if (signal.aborted) {
          resolve('cancelled')
          return
        }
        waiter.abortCleanup = () => signal.removeEventListener('abort', onAbort)
        signal.addEventListener('abort', onAbort, { once: true })
      }
      waiter.timeout = setTimeout(() => {
        this.remove(waiter, 'timed_out')
        resolve('timed_out')
      }, options?.timeoutMs ?? ORCHESTRATION_MESSAGE_WAIT_DEFAULT_TIMEOUT_MS)
      let waiters = this.waitersByHandle.get(handle)
      if (!waiters) {
        waiters = new Set()
        this.waitersByHandle.set(handle, waiters)
      }
      waiters.add(waiter)
      if (!waiter.typeFilter) {
        this.unfilteredWaitEndedAt.delete(handle)
      }
    })
  }

  /** Wake every waiter on the handle as one notification; false when none is waiting. */
  notify(handle: string): boolean {
    const waiters = this.waitersByHandle.get(handle)
    if (!waiters) {
      return false
    }
    this.resolveNotified([...waiters])
    return true
  }

  /** Wake the waiters of every handle with this prefix, one notification per handle. */
  notifyPrefix(prefix: string): void {
    for (const handle of this.waitersByHandle.keys()) {
      if (handle.startsWith(prefix)) {
        this.notify(handle)
      }
    }
  }

  cancel(handle: string): void {
    const waiters = this.waitersByHandle.get(handle)
    if (!waiters) {
      return
    }
    for (const waiter of waiters) {
      this.resolve(waiter, 'cancelled')
    }
  }

  /** Internal mailbox routing needs a read-only view of active waiters. */
  get(handle: string): ReadonlySet<RuntimeMessageWaiter> | undefined {
    return this.waitersByHandle.get(handle)
  }

  has(handle: string): boolean {
    return (this.waitersByHandle.get(handle)?.size ?? 0) > 0
  }

  get map(): ReadonlyMap<string, ReadonlySet<RuntimeMessageWaiter>> {
    return this.waitersByHandle
  }

  /** Resolve the waiters one notification selected, sharing a single wake among them. */
  resolveNotified(waiters: readonly RuntimeMessageWaiter[]): void {
    const wake = new MessageWake()
    for (const waiter of waiters) {
      this.resolve(waiter, wake)
    }
  }

  private resolve(waiter: RuntimeMessageWaiter, result: MessageWaitResult): void {
    this.remove(waiter, result)
    waiter.resolve(result)
  }

  private remove(waiter: RuntimeMessageWaiter, result: MessageWaitResult): void {
    if (waiter.timeout) {
      clearTimeout(waiter.timeout)
    }
    waiter.timeout = null
    waiter.abortCleanup?.()
    waiter.abortCleanup = null
    const waiters = this.waitersByHandle.get(waiter.handle)
    if (!waiters) {
      return
    }
    waiters.delete(waiter)
    if (!waiter.typeFilter && ![...waiters].some((other) => !other.typeFilter)) {
      this.noteUnfilteredWaitEnded(waiter.handle)
    }
    if (waiters.size === 0) {
      this.waitersByHandle.delete(waiter.handle)
      if (typeof result === 'string') {
        const { handle } = waiter
        for (const listener of this.waitEndedListeners) {
          queueMicrotask(() => listener(handle))
        }
      }
    }
  }

  private noteUnfilteredWaitEnded(handle: string): void {
    const now = performance.now()
    for (const [other, endedAt] of this.unfilteredWaitEndedAt) {
      if (now - endedAt >= ORCHESTRATION_POINTER_WAITER_GRACE_MS) {
        this.unfilteredWaitEndedAt.delete(other)
      }
    }
    this.unfilteredWaitEndedAt.set(handle, now)
  }
}
