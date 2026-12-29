import { ORCHESTRATION_MESSAGE_WAIT_DEFAULT_TIMEOUT_MS } from '../../../../shared/orchestration/mailbox/orchestration-message-wait-timeout'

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

type RunCheck = Promise<void>

export type RuntimeMessageWaiter = {
  handle: string
  /** Settles after delivery, including any audience re-waits. */
  runCheck?: RunCheck
  questionDispatchId?: string
  /** The check named this mailbox, so moving the caller's default inbox leaves it waiting. */
  named?: boolean
  /** Kept registered across notifications until cancelled or released. */
  persistent?: boolean
  typeFilter: string[] | undefined
  resolve: (result: MessageWaitResult) => void
  timeout: NodeJS.Timeout | null
  abortCleanup: (() => void) | null
}

export type PersistentMessageWaiter = {
  readonly cancelled: boolean
  waitForCancel: () => Promise<'cancelled'>
  onWake: (listener: () => void) => void
  release: () => void
}

type WaitEndedListener = (handle: string, notifiedWithoutCheck?: boolean) => void

export class RuntimeMessageWaiters {
  private readonly waitersByHandle = new Map<string, Set<RuntimeMessageWaiter>>()
  private readonly checkingRuns = new Map<string, Set<RunCheck>>()
  private readonly questionWaitCounts = new Map<string, number>()

  private readonly waitEndedListeners = new Set<WaitEndedListener>()

  /** A notified Run check can still be taking mail when another Run's wait ends. */
  waitingRunMailboxes(): ReadonlySet<string> {
    const mailboxes = new Set(this.checkingRuns.keys())
    for (const handle of this.waitersByHandle.keys()) {
      if (handle.startsWith('run:')) {
        mailboxes.add(handle)
      }
    }
    return mailboxes
  }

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
      runCheck?: RunCheck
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

  hold(
    handle: string,
    options?: { typeFilter?: readonly string[]; named?: boolean; signal?: AbortSignal }
  ): PersistentMessageWaiter {
    let cancelled = Boolean(options?.signal?.aborted)
    const cancelGate = Promise.withResolvers<'cancelled'>()
    const wakeListeners = new Set<() => void>()
    const finishCancel = (): void => {
      cancelled = true
      cancelGate.resolve('cancelled')
    }
    const waiter: RuntimeMessageWaiter = {
      handle,
      named: options?.named,
      persistent: true,
      typeFilter: options?.typeFilter ? [...options.typeFilter] : undefined,
      resolve: (r) => (r === 'cancelled' ? finishCancel() : wakeListeners.forEach((fn) => fn())),
      timeout: null,
      abortCleanup: null
    }
    if (cancelled) {
      finishCancel()
    } else {
      const onAbort = (): void => {
        this.remove(waiter, 'cancelled')
        finishCancel()
      }
      if (options?.signal) {
        waiter.abortCleanup = () => options.signal!.removeEventListener('abort', onAbort)
        options.signal.addEventListener('abort', onAbort, { once: true })
      }
      this.waitersByHandle.set(handle, (this.waitersByHandle.get(handle) ?? new Set()).add(waiter))
    }
    return {
      get cancelled() {
        return cancelled
      },
      waitForCancel: () => cancelGate.promise,
      onWake: (listener) => void (!cancelled && wakeListeners.add(listener)),
      release: () => {
        wakeListeners.clear()
        this.remove(waiter, 'cancelled')
      }
    }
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
    const wake = new MessageWake()
    for (const waiter of waiters) {
      this.resolve(waiter, wake)
    }
  }

  private resolve(waiter: RuntimeMessageWaiter, result: MessageWaitResult): void {
    if (waiter.persistent && typeof result !== 'string') {
      waiter.resolve(result)
      return
    }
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
    const { handle, runCheck } = waiter
    if (runCheck && typeof result !== 'string') {
      this.trackDelivery(handle, runCheck)
    }
    if (waiters.size === 0) {
      this.waitersByHandle.delete(handle)
      if (typeof result === 'string') {
        queueMicrotask(() => this.endWait(handle))
      } else if (handle.startsWith('run:')) {
        this.endWait(handle, true)
      }
    }
  }

  private trackDelivery(handle: string, check: RunCheck): void {
    const checks = this.checkingRuns.get(handle) ?? new Set<RunCheck>()
    if (checks.has(check)) {
      return
    }
    this.checkingRuns.set(handle, checks.add(check))
    void check.then(() => {
      checks.delete(check)
      if (!checks.size) {
        this.checkingRuns.delete(handle)
        this.endWait(handle)
      }
    })
  }

  private endWait(handle: string, notifiedWithoutCheck = false): void {
    if (this.has(handle) || this.checkingRuns.has(handle)) {
      return
    }
    for (const listener of this.waitEndedListeners) {
      listener(handle, notifiedWithoutCheck)
    }
  }
}
