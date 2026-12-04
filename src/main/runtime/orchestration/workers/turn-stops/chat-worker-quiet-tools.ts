import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { codexCollabRowAgentIds } from '../../../../../shared/agent-hook-listener/providers/codex/codex-collab-agent-tools'
import { readAgentJournalTurn } from '../../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'

export type RunningChatTool = {
  itemId: string
  name: string
  lastOutputAt: number
  quietFrom: number
  waitingFor?: string[]
}

type ToolCallLink = { itemId: string; callId: string; parentRef: string | undefined }

/** Only open calls are indexed, so child activity can find its root tool without scanning tools. */
export class ChatWorkerQuietTools {
  readonly running = new Map<string, RunningChatTool>()
  private readonly linksByItem = new Map<string, ToolCallLink>()
  private readonly linksByCall = new Map<string, ToolCallLink>()
  private readonly waitsByAgent = new Map<string, Set<RunningChatTool>>()
  private pausedAt?: number
  private turnItemId?: string

  clear(): void {
    this.turnItemId = undefined
    this.running.clear()
    this.linksByItem.clear()
    this.linksByCall.clear()
    this.waitsByAgent.clear()
    this.pausedAt = undefined
  }

  observeTurns(items: readonly AgentJournalRenderItem[]): string | undefined {
    let started: string | undefined
    for (const item of items) {
      const turn = readAgentJournalTurn(item.body)
      if (!turn || !isRootAgentJournalItem(item)) {
        continue
      }
      if (turn.state === 'running' && item.itemId !== this.turnItemId) {
        this.clear()
        this.turnItemId = item.itemId
        started = item.itemId
      } else if (turn.state !== 'running' && item.itemId === this.turnItemId) {
        this.clear()
      }
    }
    return started
  }

  isCurrent(item: AgentJournalRenderItem): boolean {
    return item.turnScope?.kind !== 'turn' || item.turnScope.turnItemId === this.turnItemId
  }

  remove(itemId: string): void {
    this.removeRunning(itemId)
    const link = this.linksByItem.get(itemId)
    if (link) {
      this.linksByItem.delete(itemId)
      if (this.linksByCall.get(link.callId) === link) {
        this.linksByCall.delete(link.callId)
      }
    }
  }

  private unindexWait(tool: RunningChatTool): void {
    if (!tool.waitingFor) {
      return
    }
    for (const agentId of tool.waitingFor) {
      const waits = this.waitsByAgent.get(agentId)
      waits?.delete(tool)
      if (waits?.size === 0) {
        this.waitsByAgent.delete(agentId)
      }
    }
  }

  private removeRunning(itemId: string): void {
    const tool = this.running.get(itemId)
    if (tool) {
      this.unindexWait(tool)
      this.running.delete(itemId)
    }
  }

  observe(item: AgentJournalRenderItem, now: number): void {
    const { body, itemId, providerParentRef } = item
    if (body.kind !== 'tool-call' || body.state !== 'running') {
      this.remove(itemId)
      return
    }
    const link = this.linksByItem.get(itemId)
    if (body.callId && (link?.callId !== body.callId || link.parentRef !== providerParentRef)) {
      const next = { itemId, callId: body.callId, parentRef: providerParentRef }
      if (link && this.linksByCall.get(link.callId) === link) {
        this.linksByCall.delete(link.callId)
      }
      this.linksByItem.set(itemId, next)
      this.linksByCall.set(next.callId, next)
    }
    if (!isRootAgentJournalItem(item)) {
      this.removeRunning(itemId)
      return
    }
    const tool: RunningChatTool = this.running.get(itemId) ?? {
      itemId,
      name: body.name,
      lastOutputAt: now,
      quietFrom: now
    }
    tool.name = body.name
    this.running.set(itemId, tool)
    if (body.name === 'wait_agent' || tool.waitingFor) {
      const ids = body.name === 'wait_agent' ? codexCollabRowAgentIds(body.input) : []
      this.unindexWait(tool)
      tool.waitingFor = ids.length > 0 ? ids : undefined
      for (const agentId of ids) {
        const waits = this.waitsByAgent.get(agentId) ?? new Set<RunningChatTool>()
        waits.add(tool)
        this.waitsByAgent.set(agentId, waits)
      }
    }
  }

  waitersFor(agentId: string | undefined): ReadonlySet<RunningChatTool> | undefined {
    return agentId === undefined ? undefined : this.waitsByAgent.get(agentId)
  }

  progressOwner(itemId: string, parentRef?: string): RunningChatTool | undefined {
    const direct = this.running.get(itemId)
    if (direct) {
      return direct
    }
    let ref = parentRef ?? this.linksByItem.get(itemId)?.parentRef
    // Match the journal producer's bound on malformed or cyclic parent links.
    for (let depth = 0; ref !== undefined && depth < 8; depth += 1) {
      const link = this.linksByCall.get(ref)
      if (!link) {
        return undefined
      }
      const root = this.running.get(link.itemId)
      if (root) {
        return root
      }
      ref = link.parentRef
    }
    return undefined
  }

  updatePause(paused: boolean, now: number): boolean {
    if (paused) {
      this.pausedAt ??= now
      return false
    }
    if (this.pausedAt === undefined) {
      return false
    }
    for (const tool of this.running.values()) {
      tool.quietFrom += now - Math.max(this.pausedAt, tool.quietFrom)
    }
    this.pausedAt = undefined
    return true
  }

  quietest(): RunningChatTool | undefined {
    let oldest: RunningChatTool | undefined
    for (const tool of this.running.values()) {
      if (!oldest || tool.quietFrom < oldest.quietFrom) {
        oldest = tool
      }
    }
    return oldest
  }
}
