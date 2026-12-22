import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipView
} from '../../../shared/window-ownership/window-claims'
import {
  getActiveSidebarWorkspaceId,
  workspaceKeyOfRow
} from '../../../shared/workspace/identity/workspace-scope'
import { setSafeProp } from '../../../shared/workspace-layout/persistence/stored-record-fields'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  createBrowserWorkspaceOwnershipPredicate,
  resolveWorkspaceShareForKey,
  type SplitWorkspaceShareContext
} from './browser-workspace-ownership-predicate'
import { createMarkdownFileOwnershipClassifier } from './window-view-close-intent-frontmatter-fence'
import {
  collectOwnedTabAndLeafIds,
  filterRecordByKeys,
  isOwnedBySender,
  type WorkspaceOwnerLookup
} from './window-view-record-fence'
import { projectScopedWorkspacesForRead } from './window-view-session-scoped-read'
import type { WorkspaceShareLookup } from './window-view-split-fence'

function filterRecordByEntries<T>(
  record: Readonly<Record<string, T>> | undefined,
  keep: (key: string, value: T) => boolean
): Record<string, T> | undefined {
  if (!record) {
    return undefined
  }
  const filtered: Record<string, T> = {}
  for (const [key, value] of Object.entries(record)) {
    if (keep(key, value)) {
      Object.defineProperty(filtered, key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true
      })
    }
  }
  return filtered
}

function projectWorkspaceTabRowsByShare<T extends { readonly id: string }>(
  record: Readonly<Record<string, T[]>> | undefined,
  ownsWorkspace: (ws: string) => boolean,
  ownsRow: (id: string) => boolean,
  splitShare: SplitWorkspaceShareContext | undefined
): Record<string, T[]> | undefined {
  if (!record) {
    return undefined
  }
  if (!splitShare) {
    return filterRecordByKeys(record, ownsWorkspace)
  }
  const projected: Record<string, T[]> = {}
  for (const [workspaceKey, rows] of Object.entries(record)) {
    const share = resolveWorkspaceShareForKey(splitShare, workspaceKey)
    if (share.kind === 'none') {
      continue
    }
    if (share.kind === 'all') {
      if (ownsWorkspace(workspaceKey)) {
        setSafeProp(projected, workspaceKey, rows)
      }
      continue
    }
    const ownedRows = rows.filter((row) => ownsRow(row.id))
    if (ownedRows.length > 0 || (rows.length === 0 && ownsWorkspace(workspaceKey))) {
      setSafeProp(projected, workspaceKey, ownedRows)
    }
  }
  return projected
}

/** A window sharing a workspace has its own split in front, kept in its view record. */
function sharedSplitInFront(
  view: WindowOwnershipView | undefined,
  partition: ExecutionHostId,
  ownsWorkspace: (ws: string) => boolean
): Record<string, string> {
  const workspace = view?.activeWorkspace
  const groupId = view?.split?.activeGroupId
  return workspace &&
    groupId &&
    workspace.hostId === partition &&
    !ownsWorkspace(workspace.workspaceKey)
    ? { [workspace.workspaceKey]: groupId }
    : {}
}

/**
 * Project a stored WorkspaceSessionState to only the workspaces owned by `senderWindowKey`
 * so main and restored secondary windows never hydrate each other's layouts or open files.
 */
export function projectWindowSessionForRead(
  stored: WorkspaceSessionState,
  hostId: string | null | undefined,
  senderWindowKey: string,
  ownerOf: WorkspaceOwnerLookup,
  hasSecondaryClaims: boolean,
  windowView?: WindowOwnershipView,
  shareOf?: WorkspaceShareLookup,
  onlyWorkspaceKeys?: ReadonlySet<string>
): WorkspaceSessionState {
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  const ownsWorkspace = (ws: string): boolean =>
    isOwnedBySender(ownerOf, senderWindowKey, partition, ws)
  const splitShare = shareOf ? { senderWindowKey, partition, shareOf } : undefined
  if (onlyWorkspaceKeys) {
    return projectScopedWorkspacesForRead(
      stored,
      partition,
      ownsWorkspace,
      onlyWorkspaceKeys,
      splitShare
    )
  }
  if (!hasSecondaryClaims && senderWindowKey === MAIN_WINDOW_KEY) {
    return stored
  }
  const ownsBrowserWorkspace = createBrowserWorkspaceOwnershipPredicate(
    stored,
    ownsWorkspace,
    undefined,
    undefined,
    splitShare
  )
  const { ownedTabIds } = collectOwnedTabAndLeafIds(
    stored,
    ownerOf,
    senderWindowKey,
    partition,
    undefined,
    shareOf
  )
  const ownsTab = (tabId: string): boolean => ownedTabIds.has(tabId)
  const isMainSender = senderWindowKey === MAIN_WINDOW_KEY
  const markdownFrontmatterVisible =
    !isMainSender && stored.markdownFrontmatterVisible !== undefined
      ? Object.keys(stored.markdownFrontmatterVisible).length > 0
        ? filterRecordByKeys(
            stored.markdownFrontmatterVisible,
            (() => {
              const classify = createMarkdownFileOwnershipClassifier(
                stored,
                {},
                ownerOf,
                senderWindowKey,
                partition
              )
              return (fileId: string) => classify(fileId) !== 'foreign'
            })()
          )
        : {}
      : stored.markdownFrontmatterVisible

  let activeWorktreeId = stored.activeWorktreeId
  let activeWorkspaceKey = stored.activeWorkspaceKey
  let activeWorkspaceExecutionHostId = stored.activeWorkspaceExecutionHostId
  let activeRepoId = stored.activeRepoId
  let activeTabId = stored.activeTabId

  if (senderWindowKey !== MAIN_WINDOW_KEY) {
    const viewWs = windowView?.activeWorkspace
    if (viewWs && isOwnedBySender(ownerOf, senderWindowKey, viewWs.hostId, viewWs.workspaceKey)) {
      activeWorktreeId = viewWs.workspaceKey
      activeWorkspaceKey = workspaceKeyOfRow(viewWs.workspaceKey)
      activeWorkspaceExecutionHostId = viewWs.hostId
      activeRepoId = windowView?.activeRepoId ?? null
      activeTabId = stored.activeTabIdByWorktree?.[viewWs.workspaceKey] ?? null
    } else {
      activeWorktreeId = null
      activeWorkspaceKey = null
      activeWorkspaceExecutionHostId = null
      activeRepoId = windowView?.activeRepoId ?? null
      activeTabId = null
    }
  } else {
    const activeId = getActiveSidebarWorkspaceId(
      stored.activeWorkspaceKey ?? null,
      stored.activeWorktreeId ?? null
    )
    const activeHost = normalizeExecutionHostId(stored.activeWorkspaceExecutionHostId) ?? partition
    if (activeId && !isOwnedBySender(ownerOf, senderWindowKey, activeHost, activeId)) {
      activeWorktreeId = null
      activeWorkspaceKey = null
      activeWorkspaceExecutionHostId = null
      activeTabId = null
    } else if (activeTabId && !ownsTab(activeTabId)) {
      activeTabId = null
    }
  }

  return {
    ...stored,
    activeRepoId,
    activeWorkspaceKey,
    activeWorkspaceExecutionHostId,
    activeWorktreeId,
    activeTabId,
    tabsByWorktree:
      projectWorkspaceTabRowsByShare(stored.tabsByWorktree, ownsWorkspace, ownsTab, splitShare) ??
      {},
    terminalLayoutsByTabId: filterRecordByKeys(stored.terminalLayoutsByTabId, ownsTab) ?? {},
    ...(stored.localOnlyScrollbackByTabId !== undefined
      ? {
          localOnlyScrollbackByTabId: filterRecordByKeys(stored.localOnlyScrollbackByTabId, ownsTab)
        }
      : {}),
    ...(stored.activeWorktreeIdsOnShutdown !== undefined
      ? { activeWorktreeIdsOnShutdown: stored.activeWorktreeIdsOnShutdown.filter(ownsWorkspace) }
      : {}),
    ...(stored.openFilesByWorktree !== undefined
      ? { openFilesByWorktree: filterRecordByKeys(stored.openFilesByWorktree, ownsWorkspace) }
      : {}),
    ...(stored.activeFileIdByWorktree !== undefined
      ? { activeFileIdByWorktree: filterRecordByKeys(stored.activeFileIdByWorktree, ownsWorkspace) }
      : {}),
    ...(stored.browserTabsByWorktree !== undefined
      ? {
          browserTabsByWorktree: projectWorkspaceTabRowsByShare(
            stored.browserTabsByWorktree,
            ownsWorkspace,
            ownsBrowserWorkspace,
            splitShare
          )
        }
      : {}),
    ...(stored.browserPagesByWorkspace !== undefined
      ? {
          browserPagesByWorkspace: filterRecordByKeys(
            stored.browserPagesByWorkspace,
            ownsBrowserWorkspace
          )
        }
      : {}),
    ...(stored.activeBrowserTabIdByWorktree !== undefined
      ? {
          activeBrowserTabIdByWorktree: filterRecordByKeys(
            stored.activeBrowserTabIdByWorktree,
            ownsWorkspace
          )
        }
      : {}),
    ...(stored.clientHostedBrowserPagesByWorktree !== undefined
      ? {
          clientHostedBrowserPagesByWorktree: filterRecordByKeys(
            stored.clientHostedBrowserPagesByWorktree,
            ownsWorkspace
          )
        }
      : {}),
    ...(stored.activeTabTypeByWorktree !== undefined
      ? {
          activeTabTypeByWorktree: filterRecordByKeys(stored.activeTabTypeByWorktree, ownsWorkspace)
        }
      : {}),
    ...(stored.activeTabIdByWorktree !== undefined
      ? { activeTabIdByWorktree: filterRecordByKeys(stored.activeTabIdByWorktree, ownsWorkspace) }
      : {}),
    ...(stored.unifiedTabs !== undefined
      ? { unifiedTabs: filterRecordByKeys(stored.unifiedTabs, ownsWorkspace) }
      : {}),
    ...(stored.tabGroups !== undefined
      ? { tabGroups: filterRecordByKeys(stored.tabGroups, ownsWorkspace) }
      : {}),
    ...(stored.tabGroupLayouts !== undefined
      ? { tabGroupLayouts: filterRecordByKeys(stored.tabGroupLayouts, ownsWorkspace) }
      : {}),
    activeGroupIdByWorktree: {
      ...filterRecordByKeys(stored.activeGroupIdByWorktree, ownsWorkspace),
      ...sharedSplitInFront(windowView, partition, ownsWorkspace)
    },
    ...(stored.remoteSessionIdsByTabId !== undefined
      ? { remoteSessionIdsByTabId: filterRecordByKeys(stored.remoteSessionIdsByTabId, ownsTab) }
      : {}),
    ...(stored.desktopRelayOwnerByTabId !== undefined
      ? {
          desktopRelayOwnerByTabId: filterRecordByKeys(stored.desktopRelayOwnerByTabId, ownsTab)
        }
      : {}),
    // Keep main's read unfiltered so paired-server saves and workspace move-backs never drop pop-out records.
    ...(!isMainSender && stored.sleepingAgentSessionsByPaneKey !== undefined
      ? {
          sleepingAgentSessionsByPaneKey: filterRecordByEntries(
            stored.sleepingAgentSessionsByPaneKey,
            (_paneKey, record) => ownsWorkspace(record.worktreeId)
          )
        }
      : {}),
    ...(markdownFrontmatterVisible !== undefined ? { markdownFrontmatterVisible } : {}),
    ...(stored.defaultTerminalTabsAppliedByWorktreeId !== undefined
      ? {
          defaultTerminalTabsAppliedByWorktreeId: filterRecordByKeys(
            stored.defaultTerminalTabsAppliedByWorktreeId,
            ownsWorkspace
          )
        }
      : {})
  }
}
