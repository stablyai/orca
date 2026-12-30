import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY, type WindowOwnershipView } from '#shared/window-ownership/window-claims'
import {
  getActiveSidebarWorkspaceId,
  workspaceKeyOfRow
} from '#shared/workspace/identity/workspace-scope'
import { setSafeProp } from '#shared/workspace-layout/persistence/stored-record-fields'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import {
  createBrowserWorkspaceOwnershipPredicate,
  resolveWorkspaceShareForKey,
  type SplitWorkspaceShareContext
} from '../browser-workspace-ownership-predicate'
import { createMarkdownFileOwnershipClassifier } from './window-view-close-intent-frontmatter-fence'
import {
  collectOwnedTabAndLeafIds,
  filterRecordByKeys,
  isOwnedBySender,
  type WorkspaceOwnerLookup
} from './window-view-record-fence'
import { projectScopedWorkspacesForRead } from './window-view-session-scoped-read'
import type { WorkspaceShareLookup } from './window-view-split-fence'
import { projectSplitsInFront } from './window-view-shared-split'

const WORKSPACE_KEYED_FIELDS = [
  'openFilesByWorktree',
  'activeFileIdByWorktree',
  'activeBrowserTabIdByWorktree',
  'clientHostedBrowserPagesByWorktree',
  'activeTabTypeByWorktree',
  'activeTabIdByWorktree',
  'unifiedTabs',
  'tabGroups',
  'tabGroupLayouts',
  'defaultTerminalTabsAppliedByWorktreeId'
] as const

const TAB_KEYED_FIELDS = ['localOnlyScrollbackByTabId', 'remoteSessionIdsByTabId'] as const

type OwnedRecordField =
  | (typeof WORKSPACE_KEYED_FIELDS)[number]
  | (typeof TAB_KEYED_FIELDS)[number]
  | 'browserPagesByWorkspace'

/** The given records with only their owned keys; an absent record stays absent. */
function ownedRecords(
  stored: WorkspaceSessionState,
  fields: readonly OwnedRecordField[],
  owns: (key: string) => boolean
): Partial<WorkspaceSessionState> {
  const owned: Partial<WorkspaceSessionState> = {}
  for (const field of fields) {
    const record: Readonly<Record<string, unknown>> | undefined = stored[field]
    if (record !== undefined) {
      Object.assign(owned, { [field]: filterRecordByKeys(record, owns) })
    }
  }
  return owned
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

type ActivePlace = Pick<
  WorkspaceSessionState,
  | 'activeRepoId'
  | 'activeWorkspaceKey'
  | 'activeWorkspaceExecutionHostId'
  | 'activeWorktreeId'
  | 'activeTabId'
>

const NO_ACTIVE_WORKSPACE = {
  activeWorkspaceKey: null,
  activeWorkspaceExecutionHostId: null,
  activeWorktreeId: null,
  activeTabId: null
}

/** A secondary window opens where its own view was, if it still owns that workspace. */
function secondaryWindowPlace(
  stored: WorkspaceSessionState,
  view: WindowOwnershipView | undefined,
  ownsOnHost: (hostId: ExecutionHostId, ws: string) => boolean
): ActivePlace {
  const activeRepoId = view?.activeRepoId ?? null
  const active = view?.activeWorkspace
  if (!active || !ownsOnHost(active.hostId, active.workspaceKey)) {
    return { activeRepoId, ...NO_ACTIVE_WORKSPACE }
  }
  return {
    activeRepoId,
    activeWorkspaceKey: workspaceKeyOfRow(active.workspaceKey),
    activeWorkspaceExecutionHostId: active.hostId,
    activeWorktreeId: active.workspaceKey,
    activeTabId: stored.activeTabIdByWorktree?.[active.workspaceKey] ?? null
  }
}

/** The main window keeps the stored place, minus a workspace or tab another window owns. */
function mainWindowPlace(
  stored: WorkspaceSessionState,
  partition: ExecutionHostId,
  ownsOnHost: (hostId: ExecutionHostId, ws: string) => boolean,
  ownsTab: (tabId: string) => boolean
): ActivePlace {
  const { activeRepoId, activeWorkspaceKey, activeWorkspaceExecutionHostId } = stored
  const { activeWorktreeId, activeTabId } = stored
  const activeWorkspaceId = getActiveSidebarWorkspaceId(
    activeWorkspaceKey ?? null,
    activeWorktreeId ?? null
  )
  const activeHost = normalizeExecutionHostId(activeWorkspaceExecutionHostId) ?? partition
  if (activeWorkspaceId && !ownsOnHost(activeHost, activeWorkspaceId)) {
    return { activeRepoId, ...NO_ACTIVE_WORKSPACE }
  }
  return {
    activeRepoId,
    activeWorkspaceKey,
    activeWorkspaceExecutionHostId,
    activeWorktreeId,
    activeTabId: activeTabId && !ownsTab(activeTabId) ? null : activeTabId
  }
}

/** Records that only a secondary window reads filtered; main reads every window's. */
function secondaryWindowRecords(
  stored: WorkspaceSessionState,
  ownsWorkspace: (ws: string) => boolean,
  classifyFiles: () => ReturnType<typeof createMarkdownFileOwnershipClassifier>
): Partial<WorkspaceSessionState> {
  const { sleepingAgentSessionsByPaneKey: sleeping, markdownFrontmatterVisible: frontmatter } =
    stored
  let classify: ReturnType<typeof classifyFiles> | undefined
  return {
    // Main keeps all of these, so paired-server saves and workspace move-backs never drop pop-out records.
    ...(sleeping !== undefined
      ? {
          sleepingAgentSessionsByPaneKey: filterRecordByKeys(sleeping, (paneKey) =>
            ownsWorkspace(sleeping[paneKey]!.worktreeId)
          )
        }
      : {}),
    ...(frontmatter !== undefined
      ? {
          markdownFrontmatterVisible: filterRecordByKeys(frontmatter, (fileId) => {
            classify ??= classifyFiles()
            return classify(fileId) !== 'foreign'
          })
        }
      : {})
  }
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
  const ownsOnHost = (host: ExecutionHostId, ws: string): boolean =>
    isOwnedBySender(ownerOf, senderWindowKey, host, ws)
  const ownsWorkspace = (ws: string): boolean => ownsOnHost(partition, ws)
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
  const isMainSender = senderWindowKey === MAIN_WINDOW_KEY
  if (!hasSecondaryClaims && isMainSender) {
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
  const activePlace = isMainSender
    ? mainWindowPlace(stored, partition, ownsOnHost, ownsTab)
    : secondaryWindowPlace(stored, windowView, ownsOnHost)

  return {
    ...stored,
    ...activePlace,
    tabsByWorktree:
      projectWorkspaceTabRowsByShare(stored.tabsByWorktree, ownsWorkspace, ownsTab, splitShare) ??
      {},
    terminalLayoutsByTabId: filterRecordByKeys(stored.terminalLayoutsByTabId, ownsTab) ?? {},
    ...ownedRecords(stored, WORKSPACE_KEYED_FIELDS, ownsWorkspace),
    ...ownedRecords(stored, TAB_KEYED_FIELDS, ownsTab),
    ...ownedRecords(stored, ['browserPagesByWorkspace'], ownsBrowserWorkspace),
    ...(stored.activeWorktreeIdsOnShutdown !== undefined
      ? { activeWorktreeIdsOnShutdown: stored.activeWorktreeIdsOnShutdown.filter(ownsWorkspace) }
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
    activeGroupIdByWorktree: projectSplitsInFront(
      stored.activeGroupIdByWorktree,
      windowView,
      partition,
      ownsWorkspace,
      splitShare
    ),
    ...(isMainSender
      ? {}
      : secondaryWindowRecords(stored, ownsWorkspace, () =>
          createMarkdownFileOwnershipClassifier(stored, {}, ownerOf, senderWindowKey, partition)
        ))
  }
}
