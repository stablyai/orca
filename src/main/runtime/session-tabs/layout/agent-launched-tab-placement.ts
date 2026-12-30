import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import { structuredAgentSessionTabId } from '#shared/agent-session/view/chat-pane-address'
import { structuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import type { OrchestrationPartyIdentity } from '#shared/orchestration/mailbox/orchestration-party-identity'
import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { findTerminalTabIdForLeaf } from '../../../persistence/terminal-topology/pane-ownership/terminal-topology-membership'

const MAX_TRACKED_LAUNCHED_TABS = 512
const MAX_LINEAGE_DEPTH = 16
const LEGACY_CHAT_TAB_PREFIX = 'structured-agent-session-'

function canonicalTabKey(tabId: string): string {
  return tabId.startsWith(LEGACY_CHAT_TAB_PREFIX)
    ? structuredAgentSessionHostTabId(tabId.slice(LEGACY_CHAT_TAB_PREFIX.length))
    : tabId
}

export type AgentTabLauncher = {
  paneKey?: string | null
  terminalHandle?: string | null
  agentSessionId?: string | null
}

export type ResolvedAgentTabPlacement = {
  groupId: string
  afterTabId: string
  launcherTabId: string
}

export type AgentLauncherRpcContext = {
  caller?: { kind: string } | null
  clientKind?: 'mobile' | 'runtime'
  orchestrationCompatibilityEvidence?: OrchestrationCompatibilityEvidence
  runtime: {
    parts: {
      records: { getTerminalPaneKey(handle: string): string | null | undefined }
    }
  }
}

export type AgentLauncherRuntime = {
  parts: {
    sessions: { getWorkspaceSessionForWorktree(worktreeId: string): WorkspaceSessionState | null }
    tabs: {
      mobileSessionTabsByWorktree: {
        get(worktreeId: string): RuntimeMobileSessionTabsSnapshot | undefined
      }
    }
    records: { getTerminalPaneKey(handle: string): string | null | undefined }
  }
}

export type WorkerStartLauncherSession = { kind: 'peer' } | { kind?: undefined; sessionId: string }

/** Bounded in-memory lineage from each agent-launched tab to the tab that launched it. */
export class AgentLaunchedTabTracker {
  private readonly launcherByTabId = new Map<string, string>()

  record(launchedTabId: string, launcherTabId: string): void {
    const child = canonicalTabKey(launchedTabId)
    const parent = canonicalTabKey(launcherTabId)
    if (!child || !parent || child === parent) {
      return
    }
    this.launcherByTabId.delete(child)
    this.launcherByTabId.set(child, parent)
    while (this.launcherByTabId.size > MAX_TRACKED_LAUNCHED_TABS) {
      const oldest = this.launcherByTabId.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.launcherByTabId.delete(oldest)
    }
  }

  forget(launchedTabId: string): void {
    this.launcherByTabId.delete(canonicalTabKey(launchedTabId))
  }

  recordChat(sessionId: string, launcherTabId: string, tabId?: string): void {
    this.record(structuredAgentSessionHostTabId(sessionId), launcherTabId)
    if (tabId) {
      this.record(tabId, launcherTabId)
    }
  }

  forgetChat(sessionId: string, tabId?: string): void {
    this.forget(structuredAgentSessionHostTabId(sessionId))
    if (tabId) {
      this.forget(tabId)
    }
  }

  isLaunchedBy(tabId: string, launcherTabId: string): boolean {
    const target = canonicalTabKey(launcherTabId)
    let current: string | undefined = canonicalTabKey(tabId)
    for (let depth = 0; depth < MAX_LINEAGE_DEPTH && current !== undefined; depth++) {
      const parent = this.launcherByTabId.get(current)
      if (parent === target) {
        return true
      }
      if (!parent || parent === current) {
        return false
      }
      current = parent
    }
    return false
  }

  /** Anchor right after `launcherTabId` and any contiguous tabs it already launched in `tabOrder`. */
  resolveAfterTabId(
    tabOrder: readonly string[],
    launcherTabId: string,
    pinnedTabIds?: ReadonlySet<string>
  ): string | undefined {
    const launcherIndex = tabOrder.indexOf(launcherTabId)
    if (launcherIndex === -1) {
      return undefined
    }
    let scanStart = launcherIndex + 1
    // Unpinned launches from a pinned tab land after the pinned prefix; scan from there to keep launch order.
    if (pinnedTabIds?.has(launcherTabId)) {
      while (scanStart < tabOrder.length && pinnedTabIds.has(tabOrder[scanStart]!)) {
        scanStart++
      }
    }
    let anchor = launcherTabId
    for (let index = scanStart; index < tabOrder.length; index++) {
      const candidate = tabOrder[index]!
      if (pinnedTabIds?.has(candidate)) {
        break
      }
      if (!this.isLaunchedBy(candidate, launcherTabId)) {
        break
      }
      anchor = candidate
    }
    return anchor
  }
}

const trackersByOwner = new WeakMap<object, AgentLaunchedTabTracker>()
const fallbackTracker = new AgentLaunchedTabTracker()

export function agentLaunchedTabTrackerFor(
  owner: object | null | undefined
): AgentLaunchedTabTracker {
  if (!owner) {
    return fallbackTracker
  }
  let tracker = trackersByOwner.get(owner)
  if (!tracker) {
    tracker = new AgentLaunchedTabTracker()
    trackersByOwner.set(owner, tracker)
  }
  return tracker
}

type GroupEntry = { readonly id: string; readonly tabOrder: readonly string[] }

function findGroupWithTab(
  groups: readonly GroupEntry[],
  tabId: string | undefined
): { group: GroupEntry; tabId: string } | undefined {
  if (!tabId) {
    return undefined
  }
  const group = groups.find((entry) => entry.tabOrder.includes(tabId))
  return group ? { group, tabId } : undefined
}

function resolveTerminalLauncherTab(
  session: WorkspaceSessionState | null,
  groups: readonly GroupEntry[],
  paneKey: string,
  fallbackSnapshot?: RuntimeMobileSessionTabsSnapshot
): { group: GroupEntry; tabId: string } | undefined {
  const parsed = parsePaneKey(paneKey)
  if (!parsed) {
    return undefined
  }
  // Leaf IDs survive pane detaches across tabs; check live ownership first so stale tab IDs do not misfire.
  const ownerTabId = session ? findTerminalTabIdForLeaf(session, parsed.leafId) : undefined
  if (ownerTabId) {
    return findGroupWithTab(groups, ownerTabId)
  }
  const snapshotTab = fallbackSnapshot?.tabs.find(
    (tab) => tab.type === 'terminal' && tab.leafId === parsed.leafId
  )
  if (snapshotTab?.type === 'terminal') {
    return findGroupWithTab(groups, snapshotTab.parentTabId)
  }
  return findGroupWithTab(groups, parsed.tabId)
}

function resolveChatLauncherTab(
  session: WorkspaceSessionState | null,
  worktreeId: string,
  groups: readonly GroupEntry[],
  agentSessionId: string,
  fallbackSnapshot?: RuntimeMobileSessionTabsSnapshot
): { group: GroupEntry; tabId: string } | undefined {
  const savedTab = session?.unifiedTabs?.[worktreeId]?.find(
    (tab) =>
      tab.contentType === 'agent-session' &&
      tab.entityId === agentSessionId &&
      groups.some((group) => group.tabOrder.includes(tab.id))
  )
  if (savedTab) {
    return findGroupWithTab(groups, savedTab.id)
  }
  const snapshotTab = fallbackSnapshot?.tabs.find(
    (tab) =>
      tab.type === 'agent-session' &&
      tab.sessionId === agentSessionId &&
      groups.some((group) => group.tabOrder.includes(tab.id))
  )
  if (snapshotTab) {
    return findGroupWithTab(groups, snapshotTab.id)
  }
  return (
    findGroupWithTab(groups, structuredAgentSessionTabId(agentSessionId)) ??
    findGroupWithTab(groups, structuredAgentSessionHostTabId(agentSessionId))
  )
}

function pinnedTabIdsFor(
  session: WorkspaceSessionState | null,
  worktreeId: string
): ReadonlySet<string> | undefined {
  const unified = session?.unifiedTabs?.[worktreeId]
  if (!unified) {
    return undefined
  }
  let pinned: Set<string> | undefined
  for (const tab of unified) {
    if (tab.isPinned) {
      pinned ??= new Set()
      pinned.add(tab.id)
    }
  }
  return pinned
}

/** Resolve placement right after the launching agent's tab (and any contiguous tabs it already opened). */
export function resolveAgentLauncherTabPlacementFromState(
  session: WorkspaceSessionState | null,
  worktreeId: string,
  launcher: AgentTabLauncher | undefined,
  tracker: AgentLaunchedTabTracker,
  fallbackSnapshot?: RuntimeMobileSessionTabsSnapshot
): ResolvedAgentTabPlacement | undefined {
  if (!launcher) {
    return undefined
  }
  const savedGroups = session?.tabGroups?.[worktreeId]
  const groups: readonly GroupEntry[] | undefined =
    savedGroups && savedGroups.length > 0 ? savedGroups : fallbackSnapshot?.tabGroups
  if (!groups || groups.length === 0) {
    return undefined
  }
  const found =
    (launcher.agentSessionId
      ? resolveChatLauncherTab(
          session,
          worktreeId,
          groups,
          launcher.agentSessionId,
          fallbackSnapshot
        )
      : undefined) ??
    (launcher.paneKey
      ? resolveTerminalLauncherTab(session, groups, launcher.paneKey, fallbackSnapshot)
      : undefined)
  if (!found) {
    return undefined
  }
  const afterTabId = tracker.resolveAfterTabId(
    found.group.tabOrder,
    found.tabId,
    pinnedTabIdsFor(session, worktreeId)
  )
  if (!afterTabId) {
    return undefined
  }
  return {
    groupId: found.group.id,
    afterTabId,
    launcherTabId: found.tabId
  }
}

export function resolveAgentLauncherTabPlacement(
  runtime: AgentLauncherRuntime,
  worktreeId: string,
  launcher: AgentTabLauncher | undefined
): ResolvedAgentTabPlacement | undefined {
  if (!launcher) {
    return undefined
  }
  const resolvedPaneKey =
    launcher.paneKey ??
    (launcher.terminalHandle
      ? runtime.parts.records.getTerminalPaneKey(launcher.terminalHandle)
      : undefined)
  const resolvedLauncher: AgentTabLauncher =
    resolvedPaneKey && resolvedPaneKey !== launcher.paneKey
      ? { ...launcher, paneKey: resolvedPaneKey }
      : launcher
  return resolveAgentLauncherTabPlacementFromState(
    runtime.parts.sessions.getWorkspaceSessionForWorktree(worktreeId),
    worktreeId,
    resolvedLauncher,
    agentLaunchedTabTrackerFor(runtime),
    runtime.parts.tabs.mobileSessionTabsByWorktree.get(worktreeId)
  )
}

/** Extract the launching local agent's tab identity from RPC evidence; ignores desktop UI and paired/remote callers. */
export function agentLauncherFromRpcContext(
  context: AgentLauncherRpcContext,
  explicitPaneKey?: string
): AgentTabLauncher | undefined {
  if (
    context.clientKind !== undefined ||
    context.caller?.kind === 'desktop' ||
    context.caller?.kind === 'paired-device'
  ) {
    return undefined
  }
  const evidence = context.orchestrationCompatibilityEvidence
  if (evidence?.host && evidence.host.kind !== 'wsl') {
    return undefined
  }
  const terminalHandle = evidence?.host ? undefined : evidence?.terminalHandle
  const paneKey =
    explicitPaneKey ??
    evidence?.paneKey ??
    (terminalHandle
      ? (context.runtime.parts.records.getTerminalPaneKey(terminalHandle) ?? undefined)
      : undefined)
  const agentSessionId = evidence?.host ? undefined : evidence?.agentSessionId
  if (!paneKey && !terminalHandle && !agentSessionId) {
    return undefined
  }
  return {
    ...(paneKey ? { paneKey } : {}),
    ...(terminalHandle ? { terminalHandle } : {}),
    ...(agentSessionId ? { agentSessionId } : {})
  }
}

/** Extract the coordinator's local tab identity for worker-start; returns undefined for paired peer coordinators. */
export function workerStartLauncher(
  runtime: {
    parts: {
      records: { getTerminalPaneKey(handle: string): string | null | undefined }
    }
  },
  from: string,
  coordinator: Pick<
    OrchestrationPartyIdentity,
    'paneKey' | 'terminalHandle' | 'orcaSessionId'
  > | null,
  callerSession: WorkerStartLauncherSession | undefined
): AgentTabLauncher | undefined {
  if (callerSession?.kind === 'peer') {
    return undefined
  }
  if (callerSession) {
    return { agentSessionId: callerSession.sessionId }
  }
  if (coordinator?.paneKey) {
    return {
      paneKey: coordinator.paneKey,
      ...(coordinator.terminalHandle ? { terminalHandle: coordinator.terminalHandle } : {})
    }
  }
  if (coordinator?.orcaSessionId) {
    return { agentSessionId: coordinator.orcaSessionId }
  }
  if (from.startsWith(ORCA_SESSION_ADDRESS_PREFIX)) {
    const sessionId = from.slice(ORCA_SESSION_ADDRESS_PREFIX.length)
    return sessionId ? { agentSessionId: sessionId } : undefined
  }
  const paneKey = from ? runtime.parts.records.getTerminalPaneKey(from) : undefined
  return paneKey || from
    ? {
        ...(paneKey ? { paneKey } : {}),
        ...(from ? { terminalHandle: from } : {})
      }
    : undefined
}
