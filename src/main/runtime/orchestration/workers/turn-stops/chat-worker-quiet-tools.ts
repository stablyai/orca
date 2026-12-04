import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'

export type RunningChatTool = {
  itemId: string
  name: string
  lastOutputAt: number
  quietFrom: number
}

type ToolCallLink = { itemId: string; callId: string; parentRef: string | undefined }

/** Only open calls are indexed, so child activity can find its root tool without scanning tools. */
export class ChatWorkerQuietTools {
  readonly running = new Map<string, RunningChatTool>()
  private readonly linksByItem = new Map<string, ToolCallLink>()
  private readonly linksByCall = new Map<string, ToolCallLink>()
  private pausedAt?: number

  clear(): void {
    this.running.clear()
    this.linksByItem.clear()
    this.linksByCall.clear()
    this.pausedAt = undefined
  }

  remove(itemId: string): void {
    this.running.delete(itemId)
    const link = this.linksByItem.get(itemId)
    if (link) {
      this.linksByItem.delete(itemId)
      if (this.linksByCall.get(link.callId) === link) {
        this.linksByCall.delete(link.callId)
      }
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
      this.running.delete(itemId)
      return
    }
    const tool = this.running.get(itemId)
    if (tool) {
      tool.name = body.name
    } else {
      this.running.set(itemId, {
        itemId,
        name: body.name,
        lastOutputAt: now,
        quietFrom: now
      })
    }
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
