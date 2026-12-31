import type { OutboundWebhookDiagnostics } from '#shared/outbound-webhooks/outbound-webhook-types'
import type { WebhookDeliveryAttemptResult } from './outbound-webhook-http-client'
import { defaultWebhookDiagnostics } from './outbound-webhook-mutations'
import type { CommittedWebhookRecord } from './outbound-webhook-store'

const DIAGNOSTICS_FLUSH_DEBOUNCE_MS = 250

/** Tracks per-subscription delivery diagnostics decoupled from immutable config snapshots, with at most one in-flight flush. */
export class OutboundWebhookDiagnosticsTracker {
  private readonly entries = new Map<
    string,
    { generation: number; diagnostics: OutboundWebhookDiagnostics }
  >()
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private dirty = false
  private flushing = false
  private rerunAfterFlush = false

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
    this.rerunAfterFlush = false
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
    if (this.flushing) {
      this.rerunAfterFlush = true
      return
    }
    if (this.flushTimer) {
      return
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      if (!this.dirty || !this.canFlush() || this.flushing) {
        return
      }
      this.dirty = false
      this.flushing = true
      void this.runFlush()
        .catch((error) => {
          console.warn('[outbound-webhooks] Failed to persist delivery diagnostics:', error)
        })
        .finally(() => {
          this.flushing = false
          if (this.rerunAfterFlush && this.canFlush()) {
            this.rerunAfterFlush = false
            this.scheduleFlush()
          } else {
            this.rerunAfterFlush = false
          }
        })
    }, DIAGNOSTICS_FLUSH_DEBOUNCE_MS)
    this.flushTimer.unref?.()
  }
}
