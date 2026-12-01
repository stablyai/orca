import type { MailHandBack } from './messages/helper-mailbox-hand-back'
import type { DispatchRowChange } from './worker-status-notice'

/** Post-commit change events pushed by OrchestrationDb in coalesced batches. */
export type OrchestrationDbChangeEvent =
  | { kind: 'mailHandBack'; handBack: MailHandBack }
  | { kind: 'mailRead'; mailboxes: readonly string[] }
  | { kind: 'workerStatus'; dispatchId: string | null; change: DispatchRowChange }
  | { kind: 'runChanged'; runId: string | null; change: DispatchRowChange }
  | { kind: 'sessionWorkers'; sessionIds: readonly string[] }
  | { kind: 'workerTerminalAutoRelease' }
  | { kind: 'federatedWorkers'; dispatchIds: readonly string[] }

export type OrchestrationDbChangeListener = (events: readonly OrchestrationDbChangeEvent[]) => void

export type DispatchWriteCollector = (dispatchId: string | null, change: DispatchRowChange) => void

type ChangeBusHost = {
  isClosed: () => boolean
  isInTransaction: () => boolean
  resolveCreatorSessionId: (dispatchId: string) => string | null
}

/**
 * Collects DB mutations and publishes them in coalesced post-commit batches,
 * never invoking runtime listeners inside a SQLite trigger or open transaction.
 */
export class OrchestrationDbChangeBus {
  private readonly listeners = new Set<OrchestrationDbChangeListener>()
  private readonly dispatchWriteCollectors: DispatchWriteCollector[] = []
  private pendingEvents: OrchestrationDbChangeEvent[] = []
  private pendingSessionDispatchIds = new Set<string>()
  private pendingAutoRelease = false
  private flushScheduled = false

  constructor(private readonly host: ChangeBusHost) {}

  subscribe(listener: OrchestrationDbChangeListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  hasListeners(): boolean {
    return this.listeners.size > 0
  }

  /** Collects dispatch writes synchronously for a single DB mutation scope (e.g. crew invalidation). */
  withDispatchWriteCollector<T>(collector: DispatchWriteCollector, run: () => T): T {
    this.dispatchWriteCollectors.push(collector)
    try {
      return run()
    } finally {
      this.dispatchWriteCollectors.pop()
    }
  }

  recordWorkerStatus(dispatchId: string | null, change: DispatchRowChange): void {
    for (let i = this.dispatchWriteCollectors.length - 1; i >= 0; i -= 1) {
      this.dispatchWriteCollectors[i]?.(dispatchId, change)
    }
    if (this.listeners.size === 0) {
      return
    }
    this.pendingEvents.push({ kind: 'workerStatus', dispatchId, change })
    if (dispatchId) {
      this.pendingSessionDispatchIds.add(dispatchId)
    }
    this.scheduleFlush()
  }

  recordRunChanged(runId: string | null, change: DispatchRowChange): void {
    if (this.listeners.size === 0) {
      return
    }
    this.pendingEvents.push({ kind: 'runChanged', runId, change })
    this.scheduleFlush()
  }

  recordMailHandBack(handBack: MailHandBack): void {
    if (this.listeners.size === 0) {
      return
    }
    this.pendingEvents.push({ kind: 'mailHandBack', handBack })
    this.scheduleFlush()
  }

  recordMailRead(mailboxes: readonly string[]): void {
    if (this.listeners.size === 0 || mailboxes.length === 0) {
      return
    }
    this.pendingEvents.push({ kind: 'mailRead', mailboxes })
    this.scheduleFlush()
  }

  recordWorkerTerminalAutoRelease(): void {
    if (this.listeners.size === 0) {
      return
    }
    this.pendingAutoRelease = true
    this.scheduleFlush()
  }

  recordFederatedWorkers(dispatchIds: readonly string[]): void {
    if (this.listeners.size === 0 || dispatchIds.length === 0) {
      return
    }
    this.pendingEvents.push({ kind: 'federatedWorkers', dispatchIds })
    for (const id of dispatchIds) {
      this.pendingSessionDispatchIds.add(id)
    }
    this.scheduleFlush()
  }

  /** Flushes queued events if no transaction is open. */
  flush(): void {
    if (this.host.isClosed() || this.host.isInTransaction()) {
      return
    }
    if (
      this.pendingEvents.length === 0 &&
      !this.pendingAutoRelease &&
      this.pendingSessionDispatchIds.size === 0
    ) {
      return
    }
    const batch = this.pendingEvents
    const autoRelease = this.pendingAutoRelease
    const dispatchIds = this.pendingSessionDispatchIds
    this.pendingEvents = []
    this.pendingAutoRelease = false
    this.pendingSessionDispatchIds = new Set()

    if (autoRelease) {
      batch.push({ kind: 'workerTerminalAutoRelease' })
    }
    if (dispatchIds.size > 0) {
      const sessionIds = new Set<string>()
      for (const id of dispatchIds) {
        const sessionId = this.host.resolveCreatorSessionId(id)
        if (sessionId) {
          sessionIds.add(sessionId)
        }
      }
      if (sessionIds.size > 0) {
        batch.push({ kind: 'sessionWorkers', sessionIds: [...sessionIds] })
      }
    }
    if (batch.length === 0) {
      return
    }
    for (const listener of this.listeners) {
      try {
        listener(batch)
      } catch (error) {
        console.warn('[orchestration] db change event listener failed', error)
      }
    }
  }

  clear(): void {
    this.pendingEvents = []
    this.pendingSessionDispatchIds.clear()
    this.pendingAutoRelease = false
    this.listeners.clear()
    this.dispatchWriteCollectors.length = 0
  }

  private scheduleFlush(): void {
    if (this.flushScheduled) {
      return
    }
    this.flushScheduled = true
    queueMicrotask(() => {
      this.flushScheduled = false
      this.flush()
    })
  }
}
