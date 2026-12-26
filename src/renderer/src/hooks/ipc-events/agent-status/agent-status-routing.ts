import { isWslHookRelayConnectionId } from '../../../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { resolveAgentPaneAuthorityKey } from '@/store/slices/agent-status/pane-authority/agent-pane-authority'
import type { AppState } from '../../../store/types'
import {
  resolveWorktreeConnectionFromRoutingIndex,
  type AgentStatusPaneRoutingIndex
} from './agent-status-pane-routing-index'
import { titleHasAgentName } from '../../../../../shared/agent-status/title/agent-name-token-match'
import type {
  AgentStatusEntry,
  AgentType,
  ParsedAgentStatusPayload
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { resolveAgentStatusIdentity } from '../../../../../shared/agent-status/identity/agent-status-identity'
import { sameAgentStatusTerminalOwner } from '../../../../../shared/agent-status/identity/agent-status-terminal-owner'
import { PROMPT_ATTENTION_HOLD_MS } from '../../../../../shared/agent-status/lifecycle/prompt-attention-hold'
import { makePaneKey, parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { useAppStore } from '../../../store/index'

export function isAgentStatusForRecentlyClosedTab(
  store: Pick<AppState, 'recentlyClosedAgentStatusTabIds' | 'recentlyRetiredAgentStatusPaneKeys'>,
  paneKey: string,
  authorityRestartId?: string
): boolean {
  const ownerPaneKey = resolveAgentPaneAuthorityKey(paneKey)
  if (authorityRestartId && ownerPaneKey !== paneKey) {
    return true
  }
  const retirement = store.recentlyRetiredAgentStatusPaneKeys?.[ownerPaneKey]
  if (
    retirement !== undefined &&
    (typeof retirement !== 'string' || retirement !== authorityRestartId)
  ) {
    return true
  }
  const tabId = parsePaneKey(ownerPaneKey)?.tabId
  return tabId ? store.recentlyClosedAgentStatusTabIds[tabId] === true : false
}

type HeldWaitFields = Pick<AgentStatusEntry, 'state' | 'awaitingPermissionHook'>

/** The host released a Claude wait this window only ever saw held, so nothing has alerted for it yet. */
export function isHeldWaitReleased(
  prior: HeldWaitFields | undefined,
  next: HeldWaitFields
): boolean {
  return (
    prior?.awaitingPermissionHook === true &&
    next.state === 'waiting' &&
    next.awaitingPermissionHook !== true
  )
}

/** The page before this one unloaded while the host still held this local Claude wait. */
export function wasWaitHeldAtPageStart(
  data: Pick<
    AgentStatusIpcPayload,
    'state' | 'agentType' | 'connectionId' | 'awaitingPermissionHook' | 'stateStartedAt'
  >
): boolean {
  const pageStartedAt = performance.timeOrigin
  return (
    data.state === 'waiting' &&
    data.agentType === 'claude' &&
    data.connectionId === null &&
    data.awaitingPermissionHook !== true &&
    data.stateStartedAt < pageStartedAt &&
    pageStartedAt < data.stateStartedAt + PROMPT_ATTENTION_HOLD_MS
  )
}

/** Seed only previously seen host replays; a changed done row may represent completion while unreachable. */
export function isSeenHostReplay(
  data: Pick<
    AgentStatusIpcPayload,
    | 'isReplay'
    | 'paneSleep'
    | 'interrupted'
    | 'mainAgent'
    | 'stateStartedAt'
    | 'turnCompletedAt'
    | 'turnEndedAt'
  >,
  state: string,
  existing:
    | Pick<
        NonNullable<ReturnType<AppState['agentStatusByPaneKey']['get']>>,
        'state' | 'stateStartedAt' | 'turnEndedAt'
      >
    | undefined
): boolean {
  if (data.isReplay !== true) {
    return false
  }
  // Sleep's own interruption is no new turn end; a completion it carries still counts.
  if (
    data.paneSleep &&
    data.interrupted === true &&
    (data.mainAgent === undefined || data.mainAgent.outcome === 'cancellation')
  ) {
    return true
  }
  // Why: with no row there is no proof the turn was unseen, so keep seeding (no reload re-fires).
  if (existing === undefined) {
    return true
  }
  // Why: rows don't keep the stamp; the completion observer dedupes the ones it already handled.
  if (state === 'working' && Number.isFinite(data.turnCompletedAt)) {
    return false
  }
  // Why: the same done segment can hold a later turn end (a Stop re-entered while unreachable).
  return (
    state !== 'done' ||
    (existing.state === 'done' &&
      existing.stateStartedAt === data.stateStartedAt &&
      existing.turnEndedAt === data.turnEndedAt)
  )
}

export function hasRuntimeBackedWorktreeAttribution(data: AgentStatusIpcPayload): boolean {
  return (
    (typeof data.terminalHandle === 'string' && data.terminalHandle.length > 0) ||
    data.orchestration !== undefined
  )
}

export function tryMakePaneKey(tabId: string, leafId: string): string | null {
  try {
    return makePaneKey(tabId, leafId)
  } catch {
    return null
  }
}

export function applyResolvedAgentTerminalTitleToTab(
  store: ReturnType<typeof useAppStore.getState>,
  paneKey: string,
  currentTabTitle: string | undefined,
  nextTitle: string | undefined
): void {
  if (
    !nextTitle ||
    !shouldApplyResolvedAgentTerminalTitleToTab(store, paneKey, currentTabTitle, nextTitle)
  ) {
    return
  }
  const parsed = parsePaneKey(paneKey)
  if (!parsed) {
    return
  }
  // Why: hook completion can arrive while the pane transport is unmounted; keep the tab label synced to the resolved state title.
  store.updateTabTitle(parsed.tabId, nextTitle)
}

/** Compare the tab title this path writes, never the independently updated pane slot. Batched events compare against staged titles so later events overwrite the latest pending value. */
export function shouldApplyResolvedAgentTerminalTitleToTab(
  store: ReturnType<typeof useAppStore.getState>,
  paneKey: string,
  currentTabTitle: string | undefined,
  nextTitle: string | undefined
): boolean {
  if (!nextTitle || nextTitle === currentTabTitle) {
    return false
  }
  const parsed = parsePaneKey(paneKey)
  if (!parsed) {
    return false
  }
  const layout = store.terminalLayoutsByTabId?.[parsed.tabId]
  if (layout?.root && layout.activeLeafId && layout.activeLeafId !== parsed.leafId) {
    return false
  }
  return true
}

export function resolveHookPayloadAgentType(
  payload: ParsedAgentStatusPayload,
  terminalTitle: string | undefined
): ParsedAgentStatusPayload {
  if (
    payload.agentType !== 'claude' ||
    !terminalTitle ||
    !titleHasAgentName(terminalTitle, 'openclaude')
  ) {
    return payload
  }
  // OpenClaude uses Claude-compatible hooks; title evidence keeps it out of Claude-only handling.
  return { ...payload, agentType: 'openclaude' }
}

/** Nested CLIs inherit the pane key; drop their hooks unless the host names them the pane's owner. */
export function isInheritedFromActivePane(
  existing: AgentStatusEntry,
  data: AgentStatusIpcPayload,
  incoming: AgentType | undefined,
  owner: { connectionId: string | null | undefined; worktreeId: string | undefined }
): boolean {
  const sameTerminal = sameAgentStatusTerminalOwner(
    { connectionId: existing.connectionId ?? null, worktreeId: existing.worktreeId },
    {
      connectionId:
        (owner.connectionId === undefined ? existing.connectionId : owner.connectionId) ?? null,
      worktreeId: data.worktreeId ?? owner.worktreeId ?? existing.worktreeId
    }
  )
  return (
    sameTerminal &&
    resolveAgentStatusIdentity({
      existing: { ...existing, agentPresence: data.paneOwner },
      incoming,
      incomingSession: data.providerSession?.id,
      now: data.receivedAt
    }).inheritedFromActivePane
  )
}

export function resolveFallbackAgentStatusOwnership(
  data: AgentStatusIpcPayload,
  authorityRestartId: string | undefined,
  routingIndex: AgentStatusPaneRoutingIndex
): {
  readonly owningWorktreeId: string
  readonly repoConnectionId: string | null
  readonly repoConnectionResolved: boolean
} | null {
  if (
    authorityRestartId ||
    !data.worktreeId ||
    (!hasRuntimeBackedWorktreeAttribution(data) && data.ownerWindowClosed !== true)
  ) {
    return null
  }
  const fallbackOwnership = resolveWorktreeConnectionFromRoutingIndex(routingIndex, data.worktreeId)
  if (fallbackOwnership.worktreeExists) {
    return {
      owningWorktreeId: data.worktreeId,
      repoConnectionId: fallbackOwnership.repoConnectionId,
      repoConnectionResolved: fallbackOwnership.repoConnectionResolved
    }
  }
  if (data.ownerWindowClosed === true) {
    // Delegated closed-main workspace (e.g. folder workspace or unhydrated worktree): main already validated the hook.
    return {
      owningWorktreeId: data.worktreeId,
      repoConnectionId: isWslHookRelayConnectionId(data.connectionId)
        ? null
        : (data.connectionId ?? null),
      repoConnectionResolved: true
    }
  }
  return null
}
