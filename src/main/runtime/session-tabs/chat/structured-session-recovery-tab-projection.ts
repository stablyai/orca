import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { namesSameLocalWorktreePath, worktreeIdentityKey } from '../../../../shared/worktree/id'
import { defaultAgentChatLabel } from '../../../../shared/agent-session/conversation-naming/agent-session-chat-label'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { RuntimeMobileSessionAgentTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { getHeadlessMobileSessionGroupId } from '../../terminal/surface/mobile-session-layout-projection'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { projectLoadedSessionTabs } from '../layout/main-layout-session-tab-move'
import { normalizeMobileSessionTabSelection } from '../layout/mobile-session-tab-selection'
import type { MainSessionTabRows } from '../layout/main-session-tab-rows'
import { withMainTabOrder } from '../layout/main-session-tab-order'
import { mobileChatTabId } from './agent-session-tab-identity'
import { resolveChatTabPlacement } from './agent-session-tab-layout'
import { recoverChatTabReferences } from './structured-session-chat-tab-reference'

export type VisibleStructuredSessionRow = {
  sessionId: string
  workspaceId: string
  agent: StructuredAgentId
}

type ProjectedSession = Pick<VisibleStructuredSessionRow, 'sessionId' | 'agent'> & { tabId: string }

function pickWorkspaceKeys<T>(
  record: Record<string, T> | undefined,
  worktreeIds: ReadonlySet<string>
): Record<string, T> | undefined {
  return record
    ? Object.fromEntries(
        [...worktreeIds].flatMap((id) => (Object.hasOwn(record, id) ? [[id, record[id]]] : []))
      )
    : undefined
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
    const record = host.isSessionTabVisible(sessionId)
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

/** Batch-project visible restored or crash-recovered chats per worktree without focus steals, duplicates, or per-chat layout reloads. */
export function projectVisibleStructuredSessionTabsBatch(
  runtime: Pick<
    OrcaRuntimeService,
    | 'mobileSessionTabsByWorktree'
    | 'storeMobileSessionSnapshot'
    | 'resolveLocalStructuredSessionSnapshotDestination'
    | 'mainLayoutWorkspace'
  >,
  sessions: Iterable<VisibleStructuredSessionRow>,
  options: {
    readSavedOrder: boolean
    getLocalSession: () => WorkspaceSessionState | null | undefined
    fallbackSavedOrder: (worktreeId: string) => MainSessionTabRows | undefined
    reopenClosedTabs: (tabIdsByWorktree: ReadonlyMap<string, ReadonlySet<string>>) => void
    shouldRepair?: (worktreeId: string, tabIds: readonly string[]) => boolean
  }
): { changedWorktrees: Set<string>; repairedWorktrees: Set<string> } {
  const destinationByWorkspace = new Map<string, string | null>()
  const batchDestinationsByIdentity = new Map<string, string[]>()
  const byWorktree = new Map<string, Map<string, ProjectedSession>>()
  for (const session of sessions) {
    let worktreeId = destinationByWorkspace.get(session.workspaceId)
    if (worktreeId === undefined) {
      worktreeId = runtime.resolveLocalStructuredSessionSnapshotDestination(session.workspaceId)
      if (worktreeId !== null) {
        const identity = worktreeIdentityKey(worktreeId)
        const existingInBatch = batchDestinationsByIdentity.get(identity)
        const matched = existingInBatch?.find((candidate) =>
          namesSameLocalWorktreePath(candidate, worktreeId!, process.platform)
        )
        if (matched) {
          worktreeId = matched
        } else if (existingInBatch) {
          existingInBatch.push(worktreeId)
        } else {
          batchDestinationsByIdentity.set(identity, [worktreeId])
        }
      }
      destinationByWorkspace.set(session.workspaceId, worktreeId)
    }
    if (worktreeId === null) {
      continue
    }
    const tabId = mobileChatTabId(session.sessionId)
    let worktreeSessions = byWorktree.get(worktreeId)
    if (!worktreeSessions) {
      worktreeSessions = new Map()
      byWorktree.set(worktreeId, worktreeSessions)
    }
    worktreeSessions.set(tabId, { sessionId: session.sessionId, tabId, agent: session.agent })
  }
  const getSavedOrder = options.readSavedOrder
    ? createBatchSavedStructuredSessionTabOrderReader(
        options.getLocalSession,
        options.fallbackSavedOrder,
        new Set(byWorktree.keys())
      )
    : () => undefined
  const changedWorktrees = new Set<string>()
  const repairedWorktrees = new Set<string>()
  const reopenedByWorktree = new Map<string, Set<string>>()
  for (const [worktreeId, sessionsByTabId] of byWorktree) {
    const existing = runtime.mobileSessionTabsByWorktree.get(worktreeId)
    const recovered = recoverChatTabReferences(
      existing?.tabs ?? [],
      runtime.mainLayoutWorkspace?.(worktreeId),
      sessionsByTabId
    )
    const { references } = recovered
    let tabs = recovered.tabs
    const recoveredReference = recovered.changed
    const existingIds = new Set(tabs.map((tab) => tab.id))
    const missing: ProjectedSession[] = []
    const allTabIds: string[] = []
    for (const session of sessionsByTabId.values()) {
      allTabIds.push(session.tabId)
      if (!existingIds.has(session.tabId)) {
        missing.push(session)
      }
    }
    if (missing.length === 0) {
      if (existing && recoveredReference) {
        runtime.storeMobileSessionSnapshot(worktreeId, {
          ...existing,
          snapshotVersion: existing.snapshotVersion + 1,
          tabs
        })
        repairedWorktrees.add(worktreeId)
      } else if (existing && options.shouldRepair?.(worktreeId, allTabIds)) {
        runtime.storeMobileSessionSnapshot(worktreeId, {
          ...existing,
          snapshotVersion: existing.snapshotVersion + 1
        })
        repairedWorktrees.add(worktreeId)
      }
      continue
    }
    const savedOrder = getSavedOrder(worktreeId)
    const navigation = existing ?? savedOrder
    tabs = [...tabs]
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
    const savedGroupByTabId = new Map<string, string>()
    for (const group of savedOrder?.tabGroups ?? []) {
      for (const tabId of group.tabOrder) {
        savedGroupByTabId.set(tabId, group.id)
      }
    }
    const defaultPlacement = savedOrder
      ? undefined
      : resolveChatTabPlacement(
          tabGroups,
          existing?.activeGroupId ?? undefined,
          undefined,
          tabs.flatMap((row) => (row.type === 'agent-session' ? [row] : []))
        )
    const groupById = new Map(tabGroups.map((group) => [group.id, group]))
    let insertAt: number | undefined
    if (defaultPlacement?.groupId && defaultPlacement.afterTabId) {
      const afterIndex =
        groupById.get(defaultPlacement.groupId)?.tabOrder.indexOf(defaultPlacement.afterTabId) ?? -1
      if (afterIndex !== -1) {
        insertAt = afterIndex + 1
      }
    }
    const reopened = new Set<string>()
    for (const session of missing) {
      const tab: RuntimeMobileSessionAgentTab = {
        type: 'agent-session',
        id: session.tabId,
        title: defaultAgentChatLabel(session.agent),
        sessionId: session.sessionId,
        agent: session.agent,
        ...(references.has(session.tabId) ? { tabReference: references.get(session.tabId)! } : {}),
        isActive: false
      }
      tabs.push(tab)
      if (!listedIds.has(tab.id)) {
        const groupId =
          (savedOrder ? savedGroupByTabId.get(tab.id) : defaultPlacement?.groupId) ??
          tabGroups[0]?.id ??
          getHeadlessMobileSessionGroupId(worktreeId)
        const group = groupById.get(groupId)
        if (group) {
          if (insertAt !== undefined && groupId === defaultPlacement?.groupId) {
            group.tabOrder.splice(insertAt, 0, tab.id)
            insertAt += 1
          } else {
            group.tabOrder.push(tab.id)
          }
          listedIds.add(tab.id)
        }
      }
      reopened.add(tab.id)
    }
    reopenedByWorktree.set(worktreeId, reopened)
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
      ...(existing?.tabGroupLayout ? { tabGroupLayout: existing.tabGroupLayout } : {}),
      tabs
    }
    const selected = savedOrder
      ? withMainTabOrder(snapshot, savedOrder, undefined)
      : normalizeMobileSessionTabSelection(snapshot)
    runtime.storeMobileSessionSnapshot(worktreeId, selected)
    changedWorktrees.add(worktreeId)
  }
  if (reopenedByWorktree.size > 0) {
    options.reopenClosedTabs(reopenedByWorktree)
  }
  return { changedWorktrees, repairedWorktrees }
}
