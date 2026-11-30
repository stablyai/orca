import type { AgentStatusClearIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { EnrichedAgentHookEventPayload } from '../server/server-types'
import type { AgentHookStatusBatch } from './agent-hook-host-protocol'

const URGENT_FLUSH_MS = 16
const COALESCE_FLUSH_MS = 250

/**
 * Coalesces host -> main status updates: state transitions and identity edges flush within 16 ms,
 * while same-state working ticks (tool events) coalesce per pane every 250 ms.
 */
export class AgentHookStatusBatcher {
  private readonly pendingUpdates = new Map<string, EnrichedAgentHookEventPayload>()
  private readonly pendingClears: AgentStatusClearIpcPayload[] = []
  private readonly pendingDrops = new Set<string>()
  private readonly lastSent = new Map<
    string,
    { state: string; providerSessionId?: string; ended?: boolean }
  >()
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private flushDueAt = Number.POSITIVE_INFINITY

  constructor(private readonly onFlush: (batch: AgentHookStatusBatch) => void) {}

  enqueueUpdate(row: EnrichedAgentHookEventPayload): void {
    this.pendingUpdates.set(row.paneKey, row)
    this.scheduleFlush(this.isUrgent(row) ? URGENT_FLUSH_MS : COALESCE_FLUSH_MS)
  }

  enqueueClear(clear: AgentStatusClearIpcPayload): void {
    this.pendingClears.push(clear)
    if ('paneKey' in clear) {
      this.pendingUpdates.delete(clear.paneKey)
      this.lastSent.delete(clear.paneKey)
    }
    this.scheduleFlush(URGENT_FLUSH_MS)
  }

  enqueueDrop(paneKey: string): void {
    this.pendingDrops.add(paneKey)
    this.pendingUpdates.delete(paneKey)
    this.lastSent.delete(paneKey)
    this.scheduleFlush(URGENT_FLUSH_MS)
  }

  flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    this.flushDueAt = Number.POSITIVE_INFINITY
    if (
      this.pendingUpdates.size === 0 &&
      this.pendingClears.length === 0 &&
      this.pendingDrops.size === 0
    ) {
      return
    }
    const updates = [...this.pendingUpdates.values()]
    this.pendingUpdates.clear()
    for (const row of updates) {
      this.lastSent.set(row.paneKey, {
        state: row.payload.state,
        providerSessionId: row.providerSession?.id,
        ended: row.agentPresence?.ended
      })
    }
    const clears = this.pendingClears.splice(0)
    const drops = [...this.pendingDrops]
    this.pendingDrops.clear()
    this.onFlush({ updates, clears, drops })
  }

  private isUrgent(row: EnrichedAgentHookEventPayload): boolean {
    if (row.isReplay) {
      return true
    }
    const prev = this.lastSent.get(row.paneKey)
    if (!prev) {
      return true
    }
    return (
      prev.state !== row.payload.state ||
      prev.providerSessionId !== row.providerSession?.id ||
      prev.ended !== row.agentPresence?.ended
    )
  }

  private scheduleFlush(delayMs: number): void {
    const dueAt = Date.now() + delayMs
    if (this.flushTimer && dueAt >= this.flushDueAt) {
      return
    }
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
    }
    this.flushDueAt = dueAt
    this.flushTimer = setTimeout(() => this.flush(), delayMs)
    this.flushTimer.unref?.()
  }
}
