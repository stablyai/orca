// Top-level calls gate task-row admission; child-owned calls identify grandchildren's parents.
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  claudeCurrentTurnIdentity,
  type ClaudeCurrentTurn
} from '../structured/turns/claude-turn-lifecycle-item'

/** Bound stores independently so child traffic cannot evict top-level spawn evidence. */
const MAX_TOP_LEVEL_TOOL_IDS = 512
const MAX_CHILD_TOOL_ORIGINS = 512

export class ClaudeToolOriginRegistry {
  private readonly topLevel = new Map<string, string | undefined>()
  private readonly childOwnerRefs = new Map<string, string>()
  private readonly turnOrigins = new Map<string, readonly string[]>()

  constructor(
    private readonly savedOrigin?: (taskId: string, toolUseId?: string) => string | undefined
  ) {}

  recordTopLevel(toolUseId: string, turnItemId?: string): void {
    if (toolUseId.length === 0) {
      return
    }
    const existing = this.topLevel.get(toolUseId)
    this.topLevel.delete(toolUseId)
    this.topLevel.set(toolUseId, turnItemId ?? existing)
    while (this.topLevel.size > MAX_TOP_LEVEL_TOOL_IDS) {
      const oldest = this.topLevel.keys().next()
      if (oldest.done || oldest.value === toolUseId) {
        break
      }
      this.topLevel.delete(oldest.value)
    }
  }

  /** Retain the owner reference so provisional child identity can resolve when stamping rows. */
  recordChildOwned(toolUseId: string, ownerRef: string): void {
    if (toolUseId.length === 0 || ownerRef.length === 0) {
      return
    }
    this.childOwnerRefs.delete(toolUseId)
    this.childOwnerRefs.set(toolUseId, ownerRef)
    while (this.childOwnerRefs.size > MAX_CHILD_TOOL_ORIGINS) {
      const oldest = this.childOwnerRefs.keys().next()
      if (oldest.done || oldest.value === toolUseId) {
        break
      }
      this.childOwnerRefs.delete(oldest.value)
    }
  }

  has(toolUseId: string): boolean {
    return this.topLevel.has(toolUseId)
  }

  rememberTurn(opened?: ClaudeCurrentTurn | null): void {
    if (!opened) {
      return
    }
    const turnItemId = agentJournalItemKey(claudeCurrentTurnIdentity(opened))
    const origins = opened.originTurnItemId
      ? [opened.originTurnItemId]
      : (opened.answeredTurnItemIds ?? [turnItemId])
    if (!origins.includes(turnItemId)) {
      this.turnOrigins.set(turnItemId, origins.flatMap(this.rootsOf))
    } else {
      this.turnOrigins.delete(turnItemId)
    }
  }

  rootsOf = (turnItemId: string): readonly string[] =>
    this.turnOrigins.get(turnItemId) ?? [turnItemId]

  // A resumed turn can gain or lose its origin before the task's reply arrives.
  launchOf = (taskId: string, toolUseId?: string): string | undefined =>
    toolUseId !== undefined && this.topLevel.has(toolUseId)
      ? this.topLevel.get(toolUseId)
      : this.savedOrigin?.(taskId, toolUseId)

  /** Null means a root-owned or unseen call. */
  childOwnerRef(toolUseId: string): string | null {
    return this.childOwnerRefs.get(toolUseId) ?? null
  }

  clear(): void {
    this.topLevel.clear()
    this.childOwnerRefs.clear()
    this.turnOrigins.clear()
  }
}
