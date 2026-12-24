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
  private readonly launches = new Map<string, string>()
  private readonly childOwnerRefs = new Map<string, string>()
  private readonly turnOrigins = new Map<string, string>()

  constructor(
    private readonly savedOrigin?: (taskId?: string, toolUseId?: string) => string | undefined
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
    if (opened?.originTurnItemId) {
      const turnItemId = agentJournalItemKey(claudeCurrentTurnIdentity(opened))
      this.turnOrigins.set(
        turnItemId,
        this.turnOrigins.get(opened.originTurnItemId) ?? opened.originTurnItemId
      )
    }
  }

  resolveOrigin = (taskId: string, toolUseId?: string): string | undefined =>
    this.rootOf(this.launchTurn(toolUseId, taskId))

  /** The turn whose own call started this run, remembered past the call cache so the run's
   *  notification still finds it. */
  launchedFrom = (toolUseId?: string): string | undefined => {
    const launch = this.launchTurn(toolUseId)
    if (toolUseId && launch) {
      this.launches.set(toolUseId, launch)
    }
    return this.rootOf(launch)
  }

  private launchTurn(toolUseId?: string, taskId?: string): string | undefined {
    if (toolUseId !== undefined) {
      const known = this.launches.get(toolUseId)
      if (known || this.topLevel.has(toolUseId)) {
        return known ?? this.topLevel.get(toolUseId)
      }
    }
    return this.savedOrigin?.(taskId, toolUseId)
  }

  private rootOf(launch: string | undefined): string | undefined {
    return launch ? (this.turnOrigins.get(launch) ?? launch) : undefined
  }

  /** Null means a root-owned or unseen call. */
  childOwnerRef(toolUseId: string): string | null {
    return this.childOwnerRefs.get(toolUseId) ?? null
  }

  clear(): void {
    this.topLevel.clear()
    this.launches.clear()
    this.childOwnerRefs.clear()
    this.turnOrigins.clear()
  }
}
