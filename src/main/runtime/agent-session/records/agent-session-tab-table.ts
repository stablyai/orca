import { isAgentSessionSurfaceTabId } from '../../../../shared/agent-session/view/agent-session-surface-tab-id'
import type { AgentSessionReserveRequest } from '../ownership/agent-session-reservation-admission'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  hasAgentSessionConversation,
  type AgentSessionStoreState
} from './agent-session-store-state'

/** Tab membership defines visibility; tab and session ids form a one-to-one mapping. */
export class AgentSessionTabTable {
  private readonly sessionByTab = new Map<string, string>()
  private readonly tabBySession = new Map<string, string>()
  /** Live chats with no tab (started in the background, or kept running past their tab's close);
   *  unlike a chat whose tab a person closed, they are still open. */
  private readonly background = new Set<string>()
  /** TEMPORARY, with `backfillBackgroundSessions`: set once chats from before the list are added. */
  backgroundBackfilled = false

  constructor(
    entries: Iterable<readonly [tabId: string, sessionId: string]> = [],
    background: Iterable<string> = []
  ) {
    for (const [tabId, sessionId] of entries) {
      this.put(tabId, sessionId)
    }
    for (const sessionId of background) {
      this.holdInBackground(sessionId)
    }
  }

  tabIdFor(sessionId: string): string | undefined {
    return this.tabBySession.get(sessionId)
  }

  sessionIdFor(tabId: string): string | undefined {
    return this.sessionByTab.get(tabId)
  }

  /** Visible sessions in tab issuance order. */
  sessionIds(): string[] {
    return [...this.sessionByTab.values()]
  }

  entries(): [tabId: string, sessionId: string][] {
    return [...this.sessionByTab.entries()]
  }

  /** Show once, using the reserved id or the id clients derive. */
  show(sessionId: string, tabId?: string): void {
    if (this.tabBySession.has(sessionId)) {
      return
    }
    const derived = structuredAgentSessionTabId(sessionId)
    this.put(tabId ?? derived, sessionId)
  }

  hide(sessionId: string): string | undefined {
    this.background.delete(sessionId)
    const tabId = this.tabBySession.get(sessionId)
    if (tabId !== undefined) {
      this.tabBySession.delete(sessionId)
      this.sessionByTab.delete(tabId)
    }
    return tabId
  }

  /** Take the tab away but keep the chat open. */
  holdInBackground(sessionId: string): void {
    this.hide(sessionId)
    this.background.add(sessionId)
  }

  isInBackground(sessionId: string): boolean {
    return this.background.has(sessionId)
  }

  backgroundSessionIds(): string[] {
    return [...this.background]
  }

  clone(): AgentSessionTabTable {
    const copy = new AgentSessionTabTable(this.sessionByTab, this.background)
    copy.backgroundBackfilled = this.backgroundBackfilled
    return copy
  }

  equals(other: AgentSessionTabTable): boolean {
    const left = this.entries()
    const right = other.entries()
    return (
      this.backgroundBackfilled === other.backgroundBackfilled &&
      this.background.size === other.background.size &&
      [...this.background].every((sessionId) => other.background.has(sessionId)) &&
      left.length === right.length &&
      left.every(([tabId, sessionId], index) => {
        const [otherTabId, otherSessionId] = right[index]
        return tabId === otherTabId && sessionId === otherSessionId
      })
    )
  }

  private put(tabId: string, sessionId: string): void {
    const owner = this.sessionByTab.get(tabId)
    if (owner !== undefined && owner !== sessionId) {
      throw agentSessionRefusalError('agent_session_conflict', { reason: 'tabIdTaken' })
    }
    this.hide(sessionId)
    this.sessionByTab.set(tabId, sessionId)
    this.tabBySession.set(sessionId, tabId)
  }
}

/** The background list as it crosses the writer boundary beside the tab entries. */
export type StoredAgentSessionBackground = { ids: string[]; backfilled: boolean }

export function storedAgentSessionBackground(
  table: AgentSessionTabTable | null
): StoredAgentSessionBackground | null {
  return table
    ? { ids: table.backgroundSessionIds(), backfilled: table.backgroundBackfilled }
    : null
}

export function agentSessionTabTableFromStored(
  entries: Iterable<readonly [tabId: string, sessionId: string]>,
  background: StoredAgentSessionBackground | null | undefined
): AgentSessionTabTable {
  const table = new AgentSessionTabTable(entries, background?.ids ?? [])
  table.backgroundBackfilled = background?.backfilled ?? false
  return table
}

/** TEMPORARY, with `backfillBackgroundSessions`: holds the named tabless chats once. */
export function backfillAgentSessionBackground(
  state: AgentSessionStoreState,
  sessionIds: readonly string[]
): string[] {
  const tabs = state.sessionTabs
  if (!tabs || tabs.backgroundBackfilled) {
    return []
  }
  const added = sessionIds.filter(
    (id) => tabs.tabIdFor(id) === undefined && hasAgentSessionConversation(state, id)
  )
  for (const sessionId of added) {
    tabs.holdInBackground(sessionId)
  }
  tabs.backgroundBackfilled = true
  return added
}

export type AgentSessionTabVisibilityOptions = {
  writerFence?: Int32Array
  check?: () => void
  capture?: (tabId: string | null) => void
  /** Hide the tab but keep the chat open (see `isSessionInBackground`). */
  background?: boolean
  shouldCloseSideChat?: () => boolean
  now?: number
}

export function canDisplaySessionTab(state: AgentSessionStoreState, id: string): boolean {
  const chat = state.records.get(id) ?? state.unreadableRecords.get(id)?.conversation
  return !!chat && chat.forkedFrom?.sideChat !== 'closed'
}

/** Derive the complete legacy selection only at a real ownership/visibility boundary. */
export function effectiveAgentSessionTabs(
  state: AgentSessionStoreState,
  legacyIds: readonly string[],
  ownShow?: string
): AgentSessionTabTable {
  if (state.sessionTabs) {
    return state.sessionTabs
  }
  const tabs = new AgentSessionTabTable()
  for (const id of legacyIds) {
    if (id !== ownShow && canDisplaySessionTab(state, id)) {
      tabs.show(id)
    }
  }
  return tabs
}

/** An empty passive reconstruction cannot establish absence as authority. */
export function initializeAgentSessionTabs(
  state: AgentSessionStoreState,
  legacyIds: readonly string[]
): void {
  if (state.sessionTabs) {
    return
  }
  const tabs = effectiveAgentSessionTabs(state, legacyIds)
  if (tabs.entries().length > 0) {
    state.sessionTabs = tabs
  }
}

export function listVisibleAgentSessionIds(state: AgentSessionStoreState): string[] {
  return (state.sessionTabs?.sessionIds() ?? []).filter((sessionId) =>
    canDisplaySessionTab(state, sessionId)
  )
}

export function agentSessionVisibleTabIndex(state: AgentSessionStoreState): {
  present: boolean
  sessionIds: string[]
} {
  return { present: state.sessionTabs !== null, sessionIds: listVisibleAgentSessionIds(state) }
}

export function setAgentSessionTabVisibility(
  state: AgentSessionStoreState,
  sessionId: string,
  visible: boolean,
  tabId?: string,
  legacyIds: readonly string[] = [],
  background = false
): void {
  if (visible && !canDisplaySessionTab(state, sessionId)) {
    throw agentSessionRefusalError('agent_session_identity_required', { reason: 'recordMissing' })
  }
  state.sessionTabs ??= effectiveAgentSessionTabs(
    state,
    legacyIds,
    visible && tabId !== undefined ? sessionId : undefined
  )
  if (visible) {
    state.sessionTabs.show(sessionId, tabId)
  } else if (background) {
    state.sessionTabs.holdInBackground(sessionId)
  } else {
    state.sessionTabs.hide(sessionId)
  }
}

export function showAgentSessionTabs(
  state: AgentSessionStoreState,
  sessionIds: readonly string[],
  legacyIds: readonly string[] = []
): void {
  for (const sessionId of sessionIds) {
    if (canDisplaySessionTab(state, sessionId)) {
      setAgentSessionTabVisibility(state, sessionId, true, undefined, legacyIds)
    }
  }
}

export type PersistedAgentSessionTab = { tabId: string; sessionId: string }

/** Check tab-id conflicts before spawn; claim only on publication so failed creates leave no restorable tab. */
export function assertReservedTabUnheld(
  state: AgentSessionStoreState,
  request: AgentSessionReserveRequest,
  legacyIds: readonly string[] = []
): void {
  if (request.surfaceTabId === undefined) {
    return
  }
  if (!isAgentSessionSurfaceTabId(request.surfaceTabId)) {
    throw agentSessionRefusalError('agent_session_operation_invalid', {
      reason: 'requestMalformed'
    })
  }
  const holder = effectiveAgentSessionTabs(state, legacyIds, request.sessionId).sessionIdFor(
    request.surfaceTabId
  )
  if (holder !== undefined && holder !== request.sessionId) {
    throw agentSessionRefusalError('agent_session_conflict', { reason: 'tabIdTaken' })
  }
}
