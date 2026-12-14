import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../shared/window-ownership/window-group-claims'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../shared/workspace/identity/workspace-scope'
import { getExecutionHostIdFromWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import type { WorkspaceShareLookup } from './window-view-split-fence'

export type SplitWorkspaceShareContext = {
  readonly senderWindowKey: string
  readonly partition: ExecutionHostId
  readonly shareOf: WorkspaceShareLookup
}

export function resolveWorkspaceShareForKey(
  splitShare: SplitWorkspaceShareContext,
  rawKey: string
): WorkspaceShare {
  const hostId = getExecutionHostIdFromWorktreeHostIdentity(rawKey) ?? splitShare.partition
  const workspaceKey = normalizeWorkspaceSessionKeyToWorkspaceId(rawKey)
  return splitShare.shareOf(splitShare.senderWindowKey, workspaceIdentityOf(hostId, workspaceKey))
}

export function buildGroupIdByTabId(
  tabGroups: WorkspaceSessionState['tabGroups'],
  worktreeId: string
): Map<string, string> {
  const groupByTabId = new Map<string, string>()
  for (const group of tabGroups?.[worktreeId] ?? []) {
    for (const tabId of group.tabOrder ?? []) {
      if (!groupByTabId.has(tabId)) {
        groupByTabId.set(tabId, group.id)
      }
    }
  }
  return groupByTabId
}

export function buildTerminalGroupIdByEntityId(
  stored: WorkspaceSessionState,
  workspaceKey: string
): Map<string, string> {
  const groupByTabId = buildGroupIdByTabId(stored.tabGroups, workspaceKey)
  const groupByEntityId = new Map<string, string>(groupByTabId)
  for (const entry of stored.unifiedTabs?.[workspaceKey] ?? []) {
    if (entry.contentType !== 'terminal') {
      continue
    }
    const groupId = groupByTabId.get(entry.id) ?? entry.groupId
    if (groupId) {
      groupByEntityId.set(entry.entityId, groupId)
    }
  }
  return groupByEntityId
}

export function buildGroupIdByBrowserWorkspaceId(
  source: Pick<
    WorkspaceSessionPatch,
    'tabGroups' | 'unifiedTabs' | 'browserTabsByWorktree' | 'activeGroupIdByWorktree'
  >,
  worktreeId: string
): Map<string, string> {
  const groupByTabId = buildGroupIdByTabId(source.tabGroups, worktreeId)
  const groupByBrowserId = new Map<string, string>()
  for (const entry of source.unifiedTabs?.[worktreeId] ?? []) {
    if (entry.contentType !== 'browser' || groupByBrowserId.has(entry.entityId)) {
      continue
    }
    const groupId = groupByTabId.get(entry.id) ?? entry.groupId
    if (groupId) {
      groupByBrowserId.set(entry.entityId, groupId)
    }
  }
  // Orphaned browser records without a unifiedTab follow the workspace's active/first group (matching loadWorkspace).
  const storedTabs = source.browserTabsByWorktree?.[worktreeId]
  if (storedTabs?.length) {
    const groups = source.tabGroups?.[worktreeId] ?? []
    const activeGroupId = source.activeGroupIdByWorktree?.[worktreeId]
    const fallbackGroupId =
      (activeGroupId && groups.some((group) => group.id === activeGroupId)
        ? activeGroupId
        : undefined) ??
      groups.find((group) => (group.tabOrder?.length ?? 0) > 0)?.id ??
      groups[0]?.id
    if (fallbackGroupId) {
      for (const tab of storedTabs) {
        if (typeof tab?.id === 'string' && !groupByBrowserId.has(tab.id)) {
          groupByBrowserId.set(tab.id, fallbackGroupId)
        }
      }
    }
  }
  return groupByBrowserId
}

/**
 * Resolve ownership of `browserPagesByWorkspace` keys (`BrowserWorkspace.id`, not `worktreeId`).
 * Stored ownership wins so a sender cannot hijack an existing foreign browser workspace; new entries
 * absent from `stored` must attribute every page to a workspace/group owned by the sender.
 * When `splitShare` is provided, split workspaces resolve ownership per group share (§3.3).
 */
export function createBrowserWorkspaceOwnershipPredicate(
  stored: WorkspaceSessionState,
  ownsWorkspace: (key: string) => boolean,
  incoming?: Pick<
    WorkspaceSessionPatch,
    'browserTabsByWorktree' | 'browserPagesByWorkspace' | 'tabGroups' | 'unifiedTabs'
  >,
  incomingEntriesSet?: Readonly<Record<string, unknown>>,
  splitShare?: SplitWorkspaceShareContext
): (browserWorkspaceId: string) => boolean {
  const worktreeByBrowserWorkspaceId = new Map<string, string>()
  for (const [worktreeId, tabs] of Object.entries(stored.browserTabsByWorktree ?? {})) {
    for (const tab of tabs ?? []) {
      if (typeof tab?.id === 'string') {
        worktreeByBrowserWorkspaceId.set(tab.id, worktreeId)
      }
    }
  }
  for (const [browserWorkspaceId, pages] of Object.entries(stored.browserPagesByWorkspace ?? {})) {
    if (worktreeByBrowserWorkspaceId.has(browserWorkspaceId)) {
      continue
    }
    const worktreeId = pages?.find((page) => typeof page?.worktreeId === 'string')?.worktreeId
    if (worktreeId) {
      worktreeByBrowserWorkspaceId.set(browserWorkspaceId, worktreeId)
    }
  }
  const incomingWorktreeByBrowserWorkspaceId = new Map<string, string>()
  for (const [worktreeId, tabs] of Object.entries(incoming?.browserTabsByWorktree ?? {})) {
    for (const tab of tabs ?? []) {
      if (typeof tab?.id === 'string' && !worktreeByBrowserWorkspaceId.has(tab.id)) {
        incomingWorktreeByBrowserWorkspaceId.set(tab.id, worktreeId)
      }
    }
  }

  const shareByWorktree = new Map<string, WorkspaceShare>()
  const storedGroupByWorktree = new Map<string, Map<string, string>>()
  const incomingGroupByWorktree = new Map<string, Map<string, string>>()
  const getShare = (worktreeId: string): WorkspaceShare => {
    let cached = shareByWorktree.get(worktreeId)
    if (!cached) {
      cached = resolveWorkspaceShareForKey(splitShare!, worktreeId)
      shareByWorktree.set(worktreeId, cached)
    }
    return cached
  }
  const ownsBrowserInWorkspace = (
    worktreeId: string,
    browserWorkspaceId: string,
    fromStored: boolean
  ): boolean => {
    if (!splitShare) {
      return ownsWorkspace(worktreeId)
    }
    const share = getShare(worktreeId)
    if (share.kind === 'all') {
      return ownsWorkspace(worktreeId)
    }
    if (share.kind === 'none') {
      return false
    }
    let storedGroups = storedGroupByWorktree.get(worktreeId)
    if (!storedGroups) {
      storedGroups = buildGroupIdByBrowserWorkspaceId(stored, worktreeId)
      storedGroupByWorktree.set(worktreeId, storedGroups)
    }
    const storedGroupId = storedGroups.get(browserWorkspaceId)
    if (storedGroupId !== undefined) {
      return share.groupIds.has(storedGroupId)
    }
    if (!fromStored && incoming) {
      let incomingGroups = incomingGroupByWorktree.get(worktreeId)
      if (!incomingGroups) {
        incomingGroups = buildGroupIdByBrowserWorkspaceId(incoming, worktreeId)
        incomingGroupByWorktree.set(worktreeId, incomingGroups)
      }
      const incomingGroupId = incomingGroups.get(browserWorkspaceId)
      if (incomingGroupId !== undefined) {
        return share.groupIds.has(incomingGroupId)
      }
    }
    return ownsWorkspace(worktreeId)
  }

  const pagesAllOwned = (browserWorkspaceId: string, rawPages: unknown): boolean => {
    if (!Array.isArray(rawPages) || rawPages.length === 0) {
      return false
    }
    return rawPages.every(
      (page) =>
        typeof page === 'object' &&
        page !== null &&
        'worktreeId' in page &&
        typeof page.worktreeId === 'string' &&
        ownsBrowserInWorkspace(page.worktreeId, browserWorkspaceId, false)
    )
  }
  return (browserWorkspaceId: string): boolean => {
    const storedWorktreeId = worktreeByBrowserWorkspaceId.get(browserWorkspaceId)
    if (storedWorktreeId !== undefined) {
      return ownsBrowserInWorkspace(storedWorktreeId, browserWorkspaceId, true)
    }
    const incomingWorktreeId = incomingWorktreeByBrowserWorkspaceId.get(browserWorkspaceId)
    if (incomingWorktreeId !== undefined) {
      return ownsBrowserInWorkspace(incomingWorktreeId, browserWorkspaceId, false)
    }
    const incomingPages =
      incomingEntriesSet?.[browserWorkspaceId] ??
      incoming?.browserPagesByWorkspace?.[browserWorkspaceId]
    return pagesAllOwned(browserWorkspaceId, incomingPages)
  }
}
