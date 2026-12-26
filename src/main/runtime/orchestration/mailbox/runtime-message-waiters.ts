import { ORCHESTRATION_MESSAGE_WAIT_DEFAULT_TIMEOUT_MS } from '../../../../shared/orchestration/mailbox/orchestration-message-wait-timeout'

import type { MailboxDeliveryBatch } from '../db/messages/role-mailbox-delivery'

/** One notification: consuming checks it wakes share the batch the first of them takes. */
export class MessageWake {
  private readonly taken = new Map<string, MailboxDeliveryBatch>()
  private readonly claimed = new Map<string, MailboxDeliveryBatch>()

  constructor(private readonly runChecks: readonly Promise<readonly string[]>[] = []) {}

  /** A peek can finish before the consuming check woken by the same notification. */
  onRunChecksEnded(reconsider: (taken: ReadonlySet<string>) => void): void {
    if (this.runChecks.length) {
      void Promise.all(this.runChecks).then((batches) => reconsider(new Set(batches.flat())))
    }
  }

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
  /** Message IDs this Run check took, including after any audience re-waits. */
  runCheck?: Promise<readonly string[]>
  questionDispatchId?: string
  /** The check named this mailbox, so moving the caller's default inbox leaves it waiting. */
  named?: boolean
  typeFilter: string[] | undefined
  resolve: (result: MessageWaitResult) => void
  timeout: NodeJS.Timeout | null
  abortCleanup: (() => void) | null
}

type WaitEndedListener = (handle: string, notification?: MessageWake) => void

export class RuntimeMessageWaiters {
  private readonly waitersByHandle = new Map<string, Set<RuntimeMessageWaiter>>()
  private readonly questionWaitCounts = new Map<string, number>()

  private readonly waitEndedListeners = new Set<WaitEndedListener>()

  /** The last wait ended empty, or a Run notification handed delivery to its checks. */
  onWaitEnded(listener: WaitEndedListener): void {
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
      runCheck?: Promise<readonly string[]>
      typeFilter?: string[]
      timeoutMs?: number
      signal?: AbortSignal
      questionDispatchId?: string
      named?: boolean
    }
  ): Promise<MessageWaitResult> {
    return new Promise((resolve) => {
      const questionDispatchId = options?.questionDispatchId
      const waiter: RuntimeMessageWaiter = {
        handle,
        runCheck: options?.runCheck,
        questionDispatchId,
        named: options?.named,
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
      if (questionDispatchId) {
        this.questionWaitCounts.set(
          questionDispatchId,
          (this.questionWaitCounts.get(questionDispatchId) ?? 0) + 1
        )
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

  cancel(handle: string, options?: { keepNamed?: boolean }): void {
    const waiters = this.waitersByHandle.get(handle)
    if (!waiters) {
      return
    }
    for (const waiter of waiters) {
      if (!options?.keepNamed || !waiter.named) {
        this.resolve(waiter, 'cancelled')
      }
    }
  }

  /** Internal mailbox routing needs a read-only view of active waiters. */
  get(handle: string): ReadonlySet<RuntimeMessageWaiter> | undefined {
    return this.waitersByHandle.get(handle)
  }

  has(handle: string): boolean {
    return (this.waitersByHandle.get(handle)?.size ?? 0) > 0
  }

  hasQuestionAnswerWait(dispatchId: string): boolean {
    return this.questionWaitCounts.has(dispatchId)
  }

  get map(): ReadonlyMap<string, ReadonlySet<RuntimeMessageWaiter>> {
    return this.waitersByHandle
  }

  /** Resolve the waiters one notification selected, sharing a single wake among them. */
  resolveNotified(waiters: readonly RuntimeMessageWaiter[]): void {
    const wake = new MessageWake(waiters.flatMap((waiter) => waiter.runCheck ?? []))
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
    if (!waiters?.delete(waiter)) {
      return
    }
    const dispatchId = waiter.questionDispatchId
    if (dispatchId) {
      const count = this.questionWaitCounts.get(dispatchId) ?? 0
      if (count > 1) {
        this.questionWaitCounts.set(dispatchId, count - 1)
      } else {
        this.questionWaitCounts.delete(dispatchId)
      }
    }
    if (waiters.size === 0) {
      this.waitersByHandle.delete(waiter.handle)
      if (typeof result === 'string') {
        const { handle } = waiter
        for (const listener of this.waitEndedListeners) {
          queueMicrotask(() => listener(handle))
        }
      } else if (waiter.handle.startsWith('run:')) {
        // Detach these holds before a new wait on the same Run can register its own.
        for (const listener of this.waitEndedListeners) {
          listener(waiter.handle, result)
        }
      }
    }
  }
}
