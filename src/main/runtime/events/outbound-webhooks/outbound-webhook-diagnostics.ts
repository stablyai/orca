import { createHash } from 'node:crypto'
import type {
  OutboundAgentEvent,
  OutboundWebhookDiagnostics,
  OutboundWebhookFilters
} from '#shared/outbound-webhooks/outbound-webhook-types'
import type { OutboundWebhookRegisterInput } from '#shared/rpc-contract/outbound-webhooks/outbound-webhooks-params'
import type { WebhookDeliveryAttemptResult } from './outbound-webhook-http-client'
import { defaultWebhookDiagnostics, type CommittedWebhookRecord } from './outbound-webhook-store'

const DIAGNOSTICS_FLUSH_DEBOUNCE_MS = 250

export function matchesWebhookFilters(
  filters: OutboundWebhookFilters,
  event: OutboundAgentEvent
): boolean {
  if (filters.workspaceId && event.workspaceId !== filters.workspaceId) {
    return false
  }
  if (filters.sessionId && event.sessionId !== filters.sessionId) {
    return false
  }
  if (filters.dispatchId && event.dispatchId !== filters.dispatchId) {
    return false
  }
  if (filters.agent && event.agent !== filters.agent) {
    return false
  }
  return true
}

export function canonicalWebhookFilters(
  filters: OutboundWebhookFilters | undefined
): OutboundWebhookFilters {
  if (!filters) {
    return {}
  }
  return {
    ...(filters.workspaceId ? { workspaceId: filters.workspaceId } : {}),
    ...(filters.sessionId ? { sessionId: filters.sessionId } : {}),
    ...(filters.dispatchId ? { dispatchId: filters.dispatchId } : {}),
    ...(filters.agent ? { agent: filters.agent } : {})
  }
}

export function computeRegisterFingerprint(
  callerKey: string,
  input: OutboundWebhookRegisterInput
): string {
  const payload = {
    callerKey,
    url: input.url,
    events: [...new Set(input.events)].sort(),
    filters: canonicalWebhookFilters(input.filters),
    name: input.name ?? null,
    enabled: input.enabled ?? true,
    secretHash: input.secret ? createHash('sha256').update(input.secret).digest('hex') : null
  }
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

/** Tracks per-subscription delivery diagnostics decoupled from immutable config snapshots, coalescing disk flushes. */
export class OutboundWebhookDiagnosticsTracker {
  private readonly entries = new Map<
    string,
    { generation: number; diagnostics: OutboundWebhookDiagnostics }
  >()
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private dirty = false

  constructor(
    private readonly now: () => number,
    private readonly canFlush: () => boolean,
    private readonly runFlush: () => Promise<void>
  ) {}

  syncLoaded(
    snapshot: ReadonlyMap<string, CommittedWebhookRecord>,
    loaded: Map<string, OutboundWebhookDiagnostics>,
    pruneMissing = false
  ): void {
    for (const [id, record] of snapshot) {
      const existing = this.entries.get(id)
      if (!existing || existing.generation !== record.generation) {
        this.entries.set(id, {
          generation: record.generation,
          diagnostics: loaded.get(id) ?? defaultWebhookDiagnostics()
        })
      }
    }
    if (pruneMissing) {
      for (const id of this.entries.keys()) {
        if (!snapshot.has(id)) {
          this.entries.delete(id)
        }
      }
    }
  }

  seed(id: string, generation: number): void {
    this.entries.set(id, { generation, diagnostics: defaultWebhookDiagnostics() })
  }

  delete(id: string): void {
    this.entries.delete(id)
  }

  read(record: Pick<CommittedWebhookRecord, 'id'>): OutboundWebhookDiagnostics {
    const entry = this.entries.get(record.id)
    return entry ? { ...entry.diagnostics } : defaultWebhookDiagnostics()
  }

  recordAttempt(
    record: CommittedWebhookRecord | undefined,
    generation: number,
    result: WebhookDeliveryAttemptResult
  ): void {
    if (!record || record.generation !== generation) {
      return
    }
    const current = this.read(record)
    this.entries.set(record.id, {
      generation,
      diagnostics: {
        ...current,
        lastDeliveryAt: this.now(),
        lastStatus: result.status,
        lastError: result.error,
        consecutiveFailures: result.ok ? 0 : current.consecutiveFailures + 1
      }
    })
    this.scheduleFlush()
  }

  recordDropped(record: CommittedWebhookRecord | undefined, generation: number): void {
    if (!record || record.generation !== generation) {
      return
    }
    const current = this.read(record)
    this.entries.set(record.id, {
      generation,
      diagnostics: { ...current, droppedCount: current.droppedCount + 1 }
    })
    this.scheduleFlush()
  }

  dispose(): void {
    this.dirty = false
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
  }

  private scheduleFlush(): void {
    if (!this.canFlush()) {
      return
    }
    this.dirty = true
    if (this.flushTimer) {
      return
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      if (!this.dirty || !this.canFlush()) {
        return
      }
      this.dirty = false
      void this.runFlush().catch((error) => {
        console.warn('[outbound-webhooks] Failed to persist delivery diagnostics:', error)
      })
    }, DIAGNOSTICS_FLUSH_DEBOUNCE_MS)
    this.flushTimer.unref?.()
  }
}
