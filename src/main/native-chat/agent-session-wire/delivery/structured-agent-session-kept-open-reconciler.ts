import {
  installProviderRelayRunGate,
  noteProviderRelayRunUnreachableExhausted,
  prefetchProviderRelayRunBatch,
  providerRelayRunLiveness,
  providerRelayRunUnknown,
  providerRelayRunUnreachableExhausted,
  type ProviderRelayRunRecord
} from '../../../provider-relay/app-provider-relays'
import { RELAY_LIST_NAMED_MAX } from '../../../daemon/protocol/daemon-provider-relay-protocol'
import { watchProviderRelayInstance } from '../../../provider-relay/provider-relay-instance-signals'
import { agentSessionRunPlacement } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import {
  createKeptOpenInstanceRetry,
  EVENT_DRIVEN_BACKOFF_MS,
  EVENT_DRIVEN_PROVIDERS,
  nextRetryDueAt,
  removeChatFromRetry,
  rescheduleInstanceRetry,
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
  retryHasAnyChats,
  wakeInstanceRetry,
  type KeptOpenInstanceRetry
} from './structured-agent-session-kept-open-schedule'

export { EVENT_DRIVEN_BACKOFF_MS }

export type StructuredAgentSessionKeptOpensInput = {
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  trackStart: <T>(start: Promise<T>) => Promise<T>
  record: (sessionId: string) => ProviderRelayRunRecord | null
  fence: (sessionId: string) => number | undefined
  settle: (
    sessionId: string,
    open: StructuredAgentSessionHostSession,
    fence: number,
    openedSince: number
  ) => Promise<void>
  onUnreachable?: (sessionId: string) => void
  onRecovered?: (sessionId: string) => void
  logger: Pick<StructuredAgentSessionLogger, 'warn'>
}

export class StructuredAgentSessionKeptOpens {
  private readonly opened = new WeakMap<StructuredAgentSessionHostSession, number>()
  private readonly retries = new Map<string, KeptOpenInstanceRetry>()
  private readonly waitingOn = new Map<string, string>()
  private timer: NodeJS.Timeout | null = null
  private timerDueAt = Number.POSITIVE_INFINITY
  private readonly cadenceFrom = Date.now()
  private disposed = false

  constructor(private readonly input: StructuredAgentSessionKeptOpensInput) {
    installProviderRelayRunGate(async (chatKey) => {
      const record = input.record(chatKey)
      if (!record) {
        return 'gone'
      }
      const wasExhausted = providerRelayRunUnreachableExhausted(chatKey)
      const verdict = await providerRelayRunLiveness(record, { fresh: true })
      if (verdict === 'gone') {
        await this.settleNow(chatKey)
      } else if (verdict === 'kept') {
        this.release(chatKey)
        if (wasExhausted) {
          this.input.onRecovered?.(chatKey)
        }
      }
      return verdict
    })
  }

  adopted(sessionId: string, session: StructuredAgentSessionHostSession): void {
    const record = providerRelayRunUnknown(sessionId) ? this.input.record(sessionId) : null
    const placement = record ? agentSessionRunPlacement(record) : null
    const instance = placement?.kind === 'relayed' ? placement.daemon.instance : null
    if (!instance || !record || this.disposed) {
      return
    }
    const isEventDriven = EVENT_DRIVEN_PROVIDERS.has(record.provider)
    this.opened.set(session, session.journal.cursor().sequence + 1)
    let retry = this.retries.get(instance)
    if (!retry) {
      const created = createKeptOpenInstanceRetry()
      created.unwatch = watchProviderRelayInstance(instance, () => this.wake(instance, created))
      retry = created
      this.retries.set(instance, retry)
    }
    if (isEventDriven) {
      retry.parkedEventChats.delete(sessionId)
      retry.eventChats.add(sessionId)
      if (retry.eventDueAt === null && !retry.running) {
        retry.eventAttempts = 0
        retry.eventDueAt = Date.now() + EVENT_DRIVEN_BACKOFF_MS[0]
      }
    } else {
      retry.pollingChats.add(sessionId)
      if (retry.pollDueAt === null && !retry.running) {
        retry.pollAttempt = 1
        retry.pollDueAt = Date.now() + RETRY_FIRST_MS
      }
    }
    this.waitingOn.set(sessionId, instance)
    this.arm(nextRetryDueAt(retry))
  }

  closed(sessionId: string): void {
    const instance = this.waitingOn.get(sessionId)
    this.waitingOn.delete(sessionId)
    const retry = instance ? this.retries.get(instance) : undefined
    if (!instance || !retry) {
      return
    }
    removeChatFromRetry(retry, sessionId)
    if (!retryHasAnyChats(retry) && !retry.running) {
      this.end(instance, retry)
    }
  }

  dispose(): void {
    this.disposed = true
    for (const retry of this.retries.values()) {
      retry.unwatch()
    }
    this.retries.clear()
    this.waitingOn.clear()
    this.disarm()
    installProviderRelayRunGate(null)
  }

  private wake(instance: string, retry: KeptOpenInstanceRetry): void {
    if (this.disposed || this.retries.get(instance) !== retry) {
      return
    }
    this.arm(wakeInstanceRetry(retry))
  }

  private arm(dueAt: number | null): void {
    if (dueAt === null || dueAt >= this.timerDueAt || this.disposed) {
      return
    }
    this.disarm()
    this.timerDueAt = dueAt
    this.timer = setTimeout(() => this.tick(), Math.max(0, dueAt - Date.now()))
    this.timer.unref?.()
  }

  private disarm(): void {
    void (this.timer && clearTimeout(this.timer))
    this.timer = null
    this.timerDueAt = Number.POSITIVE_INFINITY
  }

  private tick(): void {
    this.timer = null
    this.timerDueAt = Number.POSITIVE_INFINITY
    const now = Date.now()
    let next: number | null = null
    for (const [instance, retry] of this.retries) {
      if (retry.running) {
        continue
      }
      const runPoll = retry.pollDueAt !== null && retry.pollDueAt <= now
      const runEvent = retry.eventDueAt !== null && retry.eventDueAt <= now
      if (!runPoll && !runEvent) {
        const due = nextRetryDueAt(retry)
        if (due !== null) {
          next = next === null ? due : Math.min(next, due)
        }
        continue
      }
      if (runPoll) {
        retry.pollDueAt = null
      }
      if (runEvent) {
        retry.eventDueAt = null
      }
      retry.running = true
      retry.lastStartedAt = now
      const batchIds = [
        ...(runPoll ? retry.pollingChats : []),
        ...(runEvent ? retry.eventChats : [])
      ]
      void this.retryBatch(instance, retry, batchIds)
        .catch((error: unknown) => this.warn(instance, error))
        .finally(() => this.reschedule(instance, retry, runPoll, runEvent))
    }
    this.arm(next)
  }

  private reschedule(
    instance: string,
    retry: KeptOpenInstanceRetry,
    ranPoll: boolean,
    ranEvent: boolean
  ): void {
    retry.running = false
    if (this.disposed || this.retries.get(instance) !== retry) {
      return
    }
    if (!retryHasAnyChats(retry)) {
      this.end(instance, retry)
      return
    }
    const nextDue = rescheduleInstanceRetry(
      retry,
      ranPoll,
      ranEvent,
      () => this.nextCeilingTick(),
      (id) => {
        if (noteProviderRelayRunUnreachableExhausted(id)) {
          this.input.onUnreachable?.(id)
        }
      }
    )
    this.arm(nextDue)
  }

  private nextCeilingTick(): number {
    const after = Date.now() + RETRY_FIRST_MS
    return this.cadenceFrom + Math.ceil((after - this.cadenceFrom) / RETRY_MAX_MS) * RETRY_MAX_MS
  }

  private end(instance: string, retry: KeptOpenInstanceRetry): void {
    retry.unwatch()
    for (const id of [...retry.pollingChats, ...retry.eventChats, ...retry.parkedEventChats]) {
      this.waitingOn.delete(id)
    }
    this.retries.delete(instance)
    if (this.retries.size === 0) {
      this.disarm()
    }
  }

  private async retryBatch(
    instance: string,
    retry: KeptOpenInstanceRetry,
    chatIds: readonly string[]
  ): Promise<void> {
    const active: { id: string; record: ProviderRelayRunRecord }[] = []
    for (const id of chatIds) {
      const session = this.input.sessions.get(id)
      const record = this.input.record(id)
      if (!session || !this.opened.has(session) || !record) {
        removeChatFromRetry(retry, id)
        this.waitingOn.delete(id)
        continue
      }
      active.push({ id, record })
    }
    for (let at = 0; at < active.length; at += RELAY_LIST_NAMED_MAX) {
      const chunk = active.slice(at, at + RELAY_LIST_NAMED_MAX)
      const prefetched =
        chunk.length > 1
          ? await prefetchProviderRelayRunBatch(
              instance,
              chunk.map((item) => item.record)
            )
          : false
      await Promise.allSettled(
        chunk.map(async ({ id, record }) => {
          const wasExhausted = providerRelayRunUnreachableExhausted(id)
          const verdict = await providerRelayRunLiveness(record, { fresh: !prefetched })
          if (verdict === 'gone') {
            await this.settleSerialized(id)
          } else if (verdict === 'kept') {
            this.release(id)
            if (wasExhausted) {
              this.input.onRecovered?.(id)
            }
          }
          if (verdict !== 'unknown') {
            removeChatFromRetry(retry, id)
            this.waitingOn.delete(id)
          }
        })
      )
    }
  }

  private release(sessionId: string): void {
    const session = this.input.sessions.get(sessionId)
    void (session && this.opened.delete(session))
    this.closed(sessionId)
  }

  private settleSerialized(sessionId: string): Promise<void> {
    return this.input.trackStart(this.input.serialize(sessionId, () => this.settleNow(sessionId)))
  }

  private async settleNow(sessionId: string): Promise<void> {
    const open = this.input.sessions.get(sessionId)
    const since = open ? this.opened.get(open) : undefined
    if (!open || since === undefined) {
      return
    }
    const fence = this.input.fence(sessionId)
    if (!open.child && fence !== undefined) {
      await this.input.settle(sessionId, open, fence, since)
    }
    this.opened.delete(open)
    this.closed(sessionId)
  }

  private warn(scopeId: string, error: unknown): void {
    this.input.logger.warn('settling a chat whose agent turned out not kept failed', {
      scope: 'kept-open-reconcile',
      sessionId: scopeId,
      error
    })
  }
}
