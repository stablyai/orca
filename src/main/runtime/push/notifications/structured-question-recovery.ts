import { unrefTimer } from '#shared/timers/unref-timer'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { setImmediate } from 'node:timers/promises'
import type { MobileNotificationDismissalStore } from './mobile-notification-dismissal-store'
import { nextRetryDelayMs } from '../../../sqlite/row-cache/row-cache-failure'
import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  DISMISSAL_LIMIT,
  type DeliveredNotificationRecord
} from './mobile-notification-dismissal-entries'
import { reconcileQuestion } from './structured-attention-reconcile'
type QuestionState = { scope: AgentSessionExecutionLocation; questionId: string | null }
export type StructuredQuestionReader = (
  sessionId: string,
  signal: AbortSignal
) => Promise<QuestionState | null | undefined>
type QuestionRead = { promise: ReturnType<StructuredQuestionReader>; abort: AbortController }
type QuestionPublication = { retry: (scope: AgentSessionExecutionLocation) => void }
export class StructuredQuestionRecovery {
  private reader?: StructuredQuestionReader
  private flight?: Promise<void>
  private dirty = false
  private closed = false
  private retries?: Set<string>
  private retryTimer?: ReturnType<typeof setTimeout>
  private retryDelay = 0
  private abort = new AbortController()
  private readonly publications = new Map<string, QuestionPublication>()
  private readonly reads = new Map<string, QuestionRead>()
  constructor(
    private readonly store: () => MobileNotificationDismissalStore | null,
    private readonly retire: (delivery: DeliveredNotificationRecord) => void
  ) {}
  defer(id: string, retry?: (scope: AgentSessionExecutionLocation) => void): void {
    if (this.closed) {
      return
    }
    if (retry) {
      this.publications.set(id, { retry })
    } else {
      this.publications.delete(id)
    }
    if (this.publications.size > DISMISSAL_LIMIT) {
      this.publications.delete(this.publications.keys().next().value ?? id)
    }
  }
  reconcile = (
    _scope: AgentSessionExecutionLocation,
    sessionId: string,
    questionId: string | null
  ): void => {
    const read = this.reads.get(sessionId)
    read?.abort.abort()
    this.reads.delete(sessionId)
    const deliveries = this.store()?.liveQuestionDeliveriesForSession(sessionId)
    if (!deliveries?.length) {
      return
    }
    reconcileQuestion(deliveries, sessionId, questionId, this.retireIfLive)
    if (read && deliveries.some((d) => this.publications.has(d.notificationId))) {
      this.recover()
    }
  }
  private retireIfLive = (delivery: DeliveredNotificationRecord): void => {
    if (this.store()?.hasLiveDelivery(delivery.notificationId, delivery)) {
      this.publications.delete(delivery.notificationId)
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
    this.publications.clear()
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
        unrefTimer(this.retryTimer)
      } else {
        this.retryDelay = 0
      }
    })
  }
  /** The live questions to ask about; reads of sessions without any are ended. */
  private takeSessions(
    retries: Set<string> | undefined
  ): Map<string, DeliveredNotificationRecord[]> {
    const sessions =
      this.store()?.liveQuestionDeliveriesBySession(retries) ??
      new Map<string, DeliveredNotificationRecord[]>()
    for (const [id, read] of this.reads) {
      if (!sessions.has(id)) {
        read.abort.abort()
        this.reads.delete(id)
      }
    }
    return sessions
  }
  /** A read that outlived an earlier pass is joined, not asked again. */
  private readQuestion(id: string, reader: StructuredQuestionReader): QuestionRead {
    const running = this.reads.get(id)
    if (running) {
      return running
    }
    const abort = new AbortController()
    const promise = reader(id, AbortSignal.any([this.abort.signal, abort.signal]))
    void promise.catch(() => {})
    const read = { promise, abort }
    this.reads.set(id, read)
    return read
  }
  /** False once another reader, or a newer answer for this session, took over. */
  private isCurrent(reader: StructuredQuestionReader, id: string, read?: QuestionRead): boolean {
    return this.reader === reader && this.reads.get(id) === read
  }
  private publishIfLive(entry: DeliveredNotificationRecord, state: QuestionState | null): void {
    const publication = this.publications.get(entry.notificationId)
    if (
      publication &&
      state &&
      this.store()?.isSaved &&
      this.store()?.hasLiveDelivery(entry.notificationId, entry)
    ) {
      publication.retry(state.scope)
      if (this.publications.get(entry.notificationId) === publication) {
        this.publications.delete(entry.notificationId)
      }
    }
  }
  private async run(): Promise<void> {
    while (this.dirty && this.reader) {
      this.dirty = false
      const reader = this.reader
      const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(2_000)])
      const retries = this.retries
      this.retries = new Set<string>()
      const sessions = this.takeSessions(retries)
      let processed = 0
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
        let read: QuestionRead | undefined
        try {
          read = this.readQuestion(id, reader)
          const state = await waitForPromiseWithSignal(
            read.promise,
            AbortSignal.any([signal, read.abort.signal])
          )
          if (++observed % 16 === 0) {
            await setImmediate(undefined, { signal })
          }
          if (!this.isCurrent(reader, id, read)) {
            continue
          }
          if (state === undefined) {
            this.reads.delete(id)
            this.retries?.add(id)
            continue
          }
          this.retryDelay = 0
          const settled = new Set(state === null ? entries : [])
          if (state) {
            reconcileQuestion(entries, id, state.questionId, (entry) => settled.add(entry))
          }
          for (const entry of entries) {
            if (!this.isCurrent(reader, id, read)) {
              break
            }
            if (settled.has(entry)) {
              this.retireIfLive(entry)
            }
            this.publishIfLive(entry, state)
            if (++processed % 16 === 0) {
              await setImmediate(undefined, { signal })
            }
          }
          if (this.reads.get(id) === read) {
            this.reads.delete(id)
          }
        } catch (error) {
          if (this.isCurrent(reader, id, read)) {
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
