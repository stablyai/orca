// Tracks backgroundable running tool calls for live child sessions, separating registered
// children from a bounded early-arrival buffer so orphan churn never evicts live child work.

import { BoundedMap } from '../../../shared/collections/bounded-map'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpSubagents } from './acp-subagents'
import type { AcpToolTimeline } from './acp-tool-timeline'

export class AcpChildActiveCalls {
  private readonly active = new Map<string, Set<string>>()
  private readonly early = new BoundedMap<string, Set<string>>({ maxEntries: 128 })

  constructor(
    private readonly dialect: AcpDialect,
    private readonly subagents: AcpSubagents,
    private readonly tools: AcpToolTimeline
  ) {}

  hasActive(): boolean {
    for (const [agentId, calls] of this.active) {
      if (calls.size === 0 || this.subagents.isEnded(agentId)) {
        this.active.delete(agentId)
        continue
      }
      return true
    }
    return false
  }

  observe(
    agentId: string,
    update: ToolCallUpdate,
    toolBody: AgentJournalToolCallItem | undefined
  ): void {
    const terminal =
      update.status === 'completed' ||
      update.status === 'failed' ||
      toolBody?.state === 'completed' ||
      toolBody?.state === 'failed'
    if (terminal) {
      deleteFrom(this.active, agentId, update.toolCallId)
      deleteFrom(this.early, agentId, update.toolCallId)
      return
    }
    const state = this.tools.callState(update.toolCallId)
    if (
      !this.dialect.reactiveWakeups ||
      update.status === 'pending' ||
      state?.pending === true ||
      this.subagents.isEnded(agentId)
    ) {
      return
    }
    const name = toolBody?.name ?? update.name ?? ''
    if (
      update.kind !== 'execute' &&
      state?.execute !== true &&
      !this.dialect.canOutliveFailedTurn?.({ name })
    ) {
      return
    }
    const store = this.subagents.has(agentId) ? this.active : this.early
    let calls = store.get(agentId)
    if (!calls) {
      calls = new Set()
      store.set(agentId, calls)
    }
    calls.add(update.toolCallId)
  }

  promote(agentId: string): void {
    const buffered = this.early.get(agentId)
    if (!buffered) {
      return
    }
    this.early.delete(agentId)
    if (this.subagents.isEnded(agentId)) {
      return
    }
    let active = this.active.get(agentId)
    if (!active) {
      active = new Set()
      this.active.set(agentId, active)
    }
    for (const id of buffered) {
      active.add(id)
    }
  }

  clearChild(agentId: string): void {
    this.active.delete(agentId)
    this.early.delete(agentId)
  }

  clear(): void {
    this.active.clear()
    this.early.clear()
  }
}

function deleteFrom(
  store: Pick<Map<string, Set<string>>, 'get' | 'delete'>,
  agentId: string,
  toolCallId: string
): void {
  const calls = store.get(agentId)
  if (calls) {
    calls.delete(toolCallId)
    if (calls.size === 0) {
      store.delete(agentId)
    }
  }
}
