import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { setImmediate } from 'node:timers/promises'
import type { MobileNotificationDismissalStore } from './mobile-notification-dismissal-store'
import { nextRetryDelayMs } from '../../../sqlite/row-cache/row-cache-failure'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { DeliveredNotificationRecord } from './mobile-notification-dismissal-entries'
import { questionDeliverySession, reconcileQuestion } from './structured-attention-reconcile'

export type StructuredQuestionReader = (
  sessionId: string,
  signal: AbortSignal
) => Promise<
  | {
      scope: AgentSessionExecutionLocation
      questionId: string | null
    }
  | null
  | undefined
>

export class StructuredQuestionRecovery {
  private reader?: StructuredQuestionReader
  private flight?: Promise<void>
  private dirty = false
  private closed = false
  private retries?: Set<string>
  private retryTimer?: ReturnType<typeof setTimeout>
  private retryDelay = 0
  private abort = new AbortController()
  private readonly reads = new Map<
    string,
    {
      promise: ReturnType<StructuredQuestionReader>
      abort: AbortController
    }
  >()

  constructor(
    private readonly store: () => Pick<
      MobileNotificationDismissalStore,
      'liveDeliveries' | 'hasLiveDelivery'
    > | null,
    private readonly retire: (delivery: DeliveredNotificationRecord) => void
  ) {}

  reconcile = (
    scope: AgentSessionExecutionLocation,
    sessionId: string,
    questionId: string | null
  ): void => {
    this.reads.get(sessionId)?.abort.abort()
    this.reads.delete(sessionId)
    reconcileQuestion(
      this.store()?.liveDeliveries() ?? [],
      scope,
      sessionId,
      questionId,
      this.retireIfLive
    )
  }

  private retireIfLive = (delivery: DeliveredNotificationRecord): void => {
    if (this.store()?.hasLiveDelivery(delivery.notificationId, delivery)) {
      this.retire(delivery)
    }
  }

  attach(reader: StructuredQuestionReader): () => void {
    if (this.closed || this.reader === reader) {
      return () => {}
    }
    this.stop()
    this.abort = new AbortController()
    this.reader = reader
    this.recover()
    return () => {
      if (this.reader === reader) {
        this.stop()
      }
    }
  }

  close(): void {
    this.closed = true
    this.stop()
  }

  stop(): void {
    this.reader = undefined
    this.dirty = false
    this.retries = undefined
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    this.abort.abort()
    this.reads.clear()
  }

  recover = (): void => {
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    this.retries = undefined
    this.dirty = true
    this.start()
  }

  private start(): void {
    if (!this.reader || this.flight) {
      return
    }
    this.flight = this.run().finally(() => {
      this.flight = undefined
      if (this.dirty && this.reader) {
        this.start()
      } else if (this.reader && this.retries?.size) {
        this.retryDelay = nextRetryDelayMs(this.retryDelay, { minMs: 100, maxMs: 60_000 })
        this.retryTimer = setTimeout(() => {
          this.retryTimer = undefined
          this.dirty = true
          this.start()
        }, this.retryDelay)
        const timer: unknown = this.retryTimer
        if (
          typeof timer === 'object' &&
          timer !== null &&
          'unref' in timer &&
          typeof timer.unref === 'function'
        ) {
          timer.unref()
        }
      } else {
        this.retryDelay = 0
      }
    })
  }

  private async run(): Promise<void> {
    while (this.dirty && this.reader) {
      this.dirty = false
      const reader = this.reader
      const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(2_000)])
      const retries = this.retries
      this.retries = new Set<string>()
      const sessions = new Map<string, DeliveredNotificationRecord[]>()
      for (const delivery of this.store()?.liveDeliveries() ?? []) {
        const id = questionDeliverySession(delivery)
        if (id !== undefined && (!retries || retries.has(id))) {
          const entries = sessions.get(id) ?? []
          entries.push(delivery)
          sessions.set(id, entries)
        }
      }
      for (const [id, read] of this.reads) {
        if (!sessions.has(id)) {
          read.abort.abort()
          this.reads.delete(id)
        }
      }
      let retired = 0
      let observed = 0
      let timedOut: string | undefined
      for (const id of retries ?? sessions.keys()) {
        const entries = sessions.get(id)
        if (!entries) {
          continue
        }
        if (this.reader !== reader) {
          break
        }
        if (signal.aborted) {
          this.retries?.add(id)
          continue
        }
        let read = this.reads.get(id)
        try {
          if (!read) {
            const abort = new AbortController()
            const promise = reader(id, AbortSignal.any([this.abort.signal, abort.signal]))
            void promise.catch(() => {})
            read = { promise, abort }
            this.reads.set(id, read)
          }
          const state = await waitForPromiseWithSignal(read.promise, signal)
          if (++observed % 16 === 0) {
            await setImmediate(undefined, { signal })
          }
          if (this.reader !== reader || this.reads.get(id) !== read) {
            continue
          }
          if (state === undefined) {
            this.reads.delete(id)
            this.retries?.add(id)
            continue
          }
          this.retryDelay = 0
          const settled: DeliveredNotificationRecord[] = []
          if (state === null) {
            settled.push(...entries)
          } else {
            reconcileQuestion(entries, state.scope, id, state.questionId, (entry) =>
              settled.push(entry)
            )
          }
          for (const entry of settled) {
            if (this.reader !== reader || this.reads.get(id) !== read) {
              break
            }
            this.retireIfLive(entry)
            // Large restart recoveries yield between batches of synchronous dismissal writes.
            if (++retired % 16 === 0) {
              await setImmediate(undefined, { signal })
            }
          }
          if (this.reads.get(id) === read) {
            this.reads.delete(id)
          }
        } catch (error) {
          if (this.reader === reader && this.reads.get(id) === read) {
            this.retries?.add(id)
            if (signal.aborted) {
              timedOut = id
            } else {
              this.reads.delete(id)
              console.warn('[notifications] Could not recover question retirement', error)
            }
          }
          if (++observed % 16 === 0) {
            await setImmediate()
          }
        }
      }
      if (timedOut && this.retries?.delete(timedOut)) {
        this.retries.add(timedOut)
      }
    }
  }

  async drain(): Promise<void> {
    while (this.flight) {
      await this.flight
    }
  }
}
