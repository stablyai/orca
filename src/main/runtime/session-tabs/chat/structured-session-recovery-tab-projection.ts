import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { namesSameLocalWorktreePath, worktreeIdentityKey } from '#shared/worktree/id'
import { defaultAgentChatLabel } from '#shared/agent-session/conversation-naming/agent-session-chat-label'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { RuntimeMobileSessionAgentTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getHeadlessMobileSessionGroupId } from '../../terminal/surface/mobile-session-layout-projection'
import { loadWorkspaceLayoutWithoutReport } from '#shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '#shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { projectLoadedSessionTabs } from '../layout/main-layout-session-tab-move'
import { normalizeMobileSessionTabSelection } from '../layout/mobile-session-tab-selection'
import type { MainSessionTabRows } from '../layout/main-session-tab-rows'
import { withMainTabOrder } from '../layout/main-session-tab-order'
import { isReopenedChatTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import { mobileChatTabId } from './agent-session-tab-identity'
import { resolveChatTabPlacement } from './agent-session-tab-layout'
import type { SessionTabLists } from '../publication/session-tab-lists-contract'
import type { ChatTabDestinations } from './chat-tab-controls'

export type VisibleStructuredSessionRow = {
  sessionId: string
  workspaceId: string
  agent: StructuredAgentId
}

type ProjectedSession = {
  sessionId: string
  tabId: string
  agent: StructuredAgentId
}

function pickWorkspaceKeys<T>(
  record: Record<string, T> | undefined,
  worktreeIds: ReadonlySet<string>
): Record<string, T> | undefined {
  if (!record) {
    return undefined
  }
  const picked: Record<string, T> = {}
  for (const id of worktreeIds) {
    if (Object.hasOwn(record, id)) {
      picked[id] = record[id]!
    }
  }
  return picked
}

function narrowWorkspaceSessionForWorktrees(
  session: WorkspaceSessionState,
  worktreeIds: ReadonlySet<string>
): WorkspaceSessionState {
  return {
    ...session,
    tabsByWorktree: pickWorkspaceKeys(session.tabsByWorktree, worktreeIds) ?? {},
    ...(session.unifiedTabs
      ? { unifiedTabs: pickWorkspaceKeys(session.unifiedTabs, worktreeIds) }
      : {}),
    ...(session.tabGroups ? { tabGroups: pickWorkspaceKeys(session.tabGroups, worktreeIds) } : {}),
    ...(session.tabGroupLayouts
      ? { tabGroupLayouts: pickWorkspaceKeys(session.tabGroupLayouts, worktreeIds) }
      : {}),
    ...(session.openFilesByWorktree
      ? { openFilesByWorktree: pickWorkspaceKeys(session.openFilesByWorktree, worktreeIds) }
      : {}),
    ...(session.browserTabsByWorktree
      ? { browserTabsByWorktree: pickWorkspaceKeys(session.browserTabsByWorktree, worktreeIds) }
      : {}),
    ...(session.activeTabIdByWorktree
      ? { activeTabIdByWorktree: pickWorkspaceKeys(session.activeTabIdByWorktree, worktreeIds) }
      : {}),
    ...(session.activeGroupIdByWorktree
      ? { activeGroupIdByWorktree: pickWorkspaceKeys(session.activeGroupIdByWorktree, worktreeIds) }
      : {}),
    ...(session.activeTabTypeByWorktree
      ? { activeTabTypeByWorktree: pickWorkspaceKeys(session.activeTabTypeByWorktree, worktreeIds) }
      : {})
  }
}

/** Load only the needed worktrees from the local saved layout partition once without save/diff. */
function createBatchSavedStructuredSessionTabOrderReader(
  getLocalSession: () => WorkspaceSessionState | null | undefined,
  fallback: (worktreeId: string) => MainSessionTabRows | undefined,
  neededWorktreeIds: ReadonlySet<string>
): (worktreeId: string) => MainSessionTabRows | undefined {
  let loaded: ReturnType<typeof loadWorkspaceLayoutWithoutReport> | null | undefined
  return (worktreeId) => {
    if (loaded === undefined) {
      const session = getLocalSession()
      loaded = session
        ? loadWorkspaceLayoutWithoutReport(
            LOCAL_EXECUTION_HOST_ID,
            narrowWorkspaceSessionForWorktrees(session, neededWorktreeIds),
            nameBasedLoadContext()
          )
        : null
    }
    if (!loaded) {
      return fallback(worktreeId)
    }
    return projectLoadedSessionTabs(loaded, worktreeId) ?? undefined
  }
}

export function collectVisibleLocalStructuredSessions(
  sessionIds: Iterable<string>
): VisibleStructuredSessionRow[] {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return []
  }
  const rows: VisibleStructuredSessionRow[] = []
  for (const sessionId of sessionIds) {
    const record = host.tabs.isSessionTabVisible(sessionId)
      ? host.deps.store.getConversation(sessionId)
      : null
    if (record?.location.executionHostId === LOCAL_EXECUTION_HOST_ID) {
      rows.push({
        sessionId,
        workspaceId: record.location.workspaceId,
        agent: record.provider
      })
    }
  }
  return rows
}

/** The visible chats of each worktree by tab id; two spellings of one local path share an entry. */
function groupSessionsByWorktree(
  surfaces: Pick<ChatTabDestinations, 'resolveLocalStructuredSessionSnapshotDestination'>,
  sessions: Iterable<VisibleStructuredSessionRow>
): Map<string, Map<string, ProjectedSession>> {
  const destinationByWorkspace = new Map<string, string | null>()
  const destinationsByIdentity = new Map<string, string[]>()
  const resolveDestination = (workspaceId: string): string | null => {
    const destination = surfaces.resolveLocalStructuredSessionSnapshotDestination(workspaceId)
    if (destination === null) {
      return null
    }
    const identity = worktreeIdentityKey(destination)
    const known = destinationsByIdentity.get(identity) ?? []
    const sameWorktree = known.find((candidate) =>
      namesSameLocalWorktreePath(candidate, destination, process.platform)
    )
    if (!sameWorktree) {
      known.push(destination)
      destinationsByIdentity.set(identity, known)
    }
    return sameWorktree ?? destination
  }
  const byWorktree = new Map<string, Map<string, ProjectedSession>>()
  for (const { sessionId, workspaceId, agent } of sessions) {
    let worktreeId = destinationByWorkspace.get(workspaceId)
    if (worktreeId === undefined) {
      worktreeId = resolveDestination(workspaceId)
      destinationByWorkspace.set(workspaceId, worktreeId)
    }
    if (worktreeId === null) {
      continue
    }
    const tabId = mobileChatTabId(sessionId)
    let worktreeSessions = byWorktree.get(worktreeId)
    if (!worktreeSessions) {
      worktreeSessions = new Map()
      byWorktree.set(worktreeId, worktreeSessions)
    }
    worktreeSessions.set(tabId, { sessionId, tabId, agent })
  }
  return byWorktree
}

/** Adds each tab to its saved group's order, or else to the active group (the first one under a saved
 *  order). A tab whose saved group is not here stays unlisted; `withMainTabOrder` places it. */
function addToTabOrders(
  tabGroups: { id: string; tabOrder: string[] }[],
  tabIds: readonly string[],
  activeGroupId: string | undefined,
  savedOrder: MainSessionTabRows | undefined
): void {
  const [firstGroup] = tabGroups
  if (!firstGroup) {
    return
  }
  const activeId = savedOrder
    ? undefined
    : resolveChatTabPlacement(tabGroups, activeGroupId).groupId
  const defaultGroupId = activeId ?? firstGroup.id
  const savedGroupByTabId = new Map<string, string>()
  for (const { id, tabOrder } of savedOrder?.tabGroups ?? []) {
    for (const tabId of tabOrder) {
      savedGroupByTabId.set(tabId, id)
    }
  }
  const groupById = new Map(tabGroups.map((group) => [group.id, group]))
  for (const tabId of tabIds) {
    groupById.get(savedGroupByTabId.get(tabId) ?? defaultGroupId)?.tabOrder.push(tabId)
  }
}

function snapshotWithSessions(
  worktreeId: string,
  sessions: readonly ProjectedSession[],
  existing: RuntimeMobileSessionTabsSnapshot | undefined,
  savedOrder: MainSessionTabRows | undefined,
  restoring: boolean
): RuntimeMobileSessionTabsSnapshot {
  const navigation = existing ?? savedOrder
  const tabGroups = (
    navigation?.tabGroups ?? [
      {
        id: getHeadlessMobileSessionGroupId(worktreeId),
        activeTabId: navigation?.activeTabId ?? null,
        tabOrder: []
      }
    ]
  ).map((group) => ({ ...group, tabOrder: [...group.tabOrder] }))
  const listedIds = new Set(tabGroups.flatMap((group) => group.tabOrder))
  const unlistedIds = sessions.map(({ tabId }) => tabId).filter((tabId) => !listedIds.has(tabId))
  addToTabOrders(tabGroups, unlistedIds, existing?.activeGroupId ?? undefined, savedOrder)
  const newTabs = sessions.map(({ sessionId, tabId, agent }): RuntimeMobileSessionAgentTab => ({
    type: 'agent-session',
    id: tabId,
    title: defaultAgentChatLabel(agent),
    sessionId,
    agent,
    isActive: false
  }))
  const snapshot: RuntimeMobileSessionTabsSnapshot = {
    ...existing,
    worktree: worktreeId,
    publicationEpoch: existing?.publicationEpoch ?? `structured:${Date.now().toString(36)}`,
    snapshotVersion: (existing?.snapshotVersion ?? 0) + 1,
    activeGroupId: navigation
      ? navigation.activeGroupId
      : (tabGroups[0]?.id ?? getHeadlessMobileSessionGroupId(worktreeId)),
    activeTabId: navigation?.activeTabId ?? null,
    activeTabType: navigation?.activeTabType ?? null,
    ...(navigation?.tabGroups !== undefined || !existing ? { tabGroups } : {}),
    tabs: [...(existing?.tabs ?? []), ...newTabs]
  }
  // Hydration cannot select a reopened chat until its exact row has been restored.
  const reopened =
    restoring &&
    existing?.publicationEpoch.startsWith('headless-hydrated:') &&
    existing.activeGroupId === savedOrder?.activeGroupId
      ? newTabs.find((tab) => tab.id === savedOrder?.activeTabId && isReopenedChatTabId(tab.id))
      : undefined
  return savedOrder
    ? withMainTabOrder(snapshot, savedOrder, reopened)
    : normalizeMobileSessionTabSelection(snapshot)
}

/** Batch-project visible restored or crash-recovered chats per worktree without focus steals, duplicates, or per-chat layout reloads. */
export function projectVisibleStructuredSessionTabsBatch(
  surfaces: Pick<SessionTabLists, 'mobileSessionTabsByWorktree' | 'storeMobileSessionSnapshot'> &
    Pick<ChatTabDestinations, 'resolveLocalStructuredSessionSnapshotDestination'>,
  sessions: Iterable<VisibleStructuredSessionRow>,
  options: {
    getLocalSession: () => WorkspaceSessionState | null | undefined
    fallbackSavedOrder: (worktreeId: string) => MainSessionTabRows | undefined
    reopenClosedTabs: (tabIdsByWorktree: ReadonlyMap<string, ReadonlySet<string>>) => void
    shouldRepair?: (worktreeId: string, tabIds: readonly string[]) => boolean
  }
): { changedWorktrees: Set<string>; repairedWorktrees: Set<string> } {
  const byWorktree = groupSessionsByWorktree(surfaces, sessions)
  const getSavedOrder = createBatchSavedStructuredSessionTabOrderReader(
    options.getLocalSession,
    options.fallbackSavedOrder,
    new Set(byWorktree.keys())
  )
  const changedWorktrees = new Set<string>()
  const repairedWorktrees = new Set<string>()
  const reopenedByWorktree = new Map<string, Set<string>>()
  for (const [worktreeId, sessionsByTabId] of byWorktree) {
    const existing = surfaces.mobileSessionTabsByWorktree.get(worktreeId)
    const existingIds = new Set(existing?.tabs.map((tab) => tab.id))
    const missing = [...sessionsByTabId.values()].filter(({ tabId }) => !existingIds.has(tabId))
    if (missing.length > 0) {
      const savedOrder = getSavedOrder(worktreeId)
      const snapshot = snapshotWithSessions(
        worktreeId,
        missing,
        existing,
        savedOrder,
        !options.shouldRepair
      )
      surfaces.storeMobileSessionSnapshot(worktreeId, snapshot)
      reopenedByWorktree.set(worktreeId, new Set(missing.map(({ tabId }) => tabId)))
      changedWorktrees.add(worktreeId)
    } else if (existing && options.shouldRepair?.(worktreeId, [...sessionsByTabId.keys()])) {
      surfaces.storeMobileSessionSnapshot(worktreeId, {
        ...existing,
        snapshotVersion: existing.snapshotVersion + 1
      })
      repairedWorktrees.add(worktreeId)
    }
  }
  if (reopenedByWorktree.size > 0) {
    options.reopenClosedTabs(reopenedByWorktree)
  }
  return { changedWorktrees, repairedWorktrees }
}
