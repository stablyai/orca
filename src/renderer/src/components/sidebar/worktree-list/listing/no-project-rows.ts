import type { AppState } from '@/store/types'
import { isThreadHomeOpen } from '@/store/workspaces/catalog/folders-on-offer'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { groupedBy } from '#shared/collections/grouped-by'
import {
  getLocalExecutionHostLabel,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import {
  getFolderWorkspaceHostIdentity,
  getFolderWorkspaceWorktree,
  getFolderWorkspaceWorktreeHostId
} from '#shared/folder-workspaces/folder-workspace-worktree'
import { isThreadHomeRequestOrGroup } from '#shared/folder-workspaces/thread-home'
import {
  isStandaloneTerminalWorktree,
  isThreadHomeWorktree,
  isThreadWorktree
} from '#shared/folder-workspaces/thread-home-worktree'
import {
  withoutRelayedWslCopies,
  type RelayedWslCopies
} from '#shared/remote-runtime/relay/relayed-wsl-listed-copies'
import {
  indexHiddenProjects,
  withoutHiddenFilterRepoIds
} from '#shared/project/catalog/hidden-projects'
import { getVisibleSidebarHostIdSet } from '#shared/sidebar-list/hosts/host-filtering'
import {
  getFallbackHost,
  type HostHeaderRow,
  type HostSectionOption,
  type HostSectionRow
} from '#shared/sidebar-list/hosts/host-section-rows'
import {
  scopeFolderWorkspacesForProjectWindow,
  type ProjectWindowScope
} from '#shared/sidebar-list/project-window-scope'
import { OTHER_WINDOWS_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import { buildFolderWorkspaceRow } from '#shared/sidebar-list/sections/row-builders'
import { withoutPoppedOutFolderWorkspaces } from '#shared/sidebar-list/windows/popped-out-workspace-filter'
import type { WindowOwnershipLookup } from '#shared/window-ownership/window-ownership-lookup'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  isFolderWorkspaceFromOtherDevice
} from '#shared/workspace-view/workspace-creator-visibility'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Worktree } from '#shared/worktree/types'

/** What main calls the folder older versions shared, until the user renames it. */
export const SHARED_THREAD_HOME_NAME = 'Home'

export type ListedThreadHomesOptions = {
  readonly hideWorkspacesFromOtherDevices?: boolean
  readonly pairedDeviceIdsByEnvironment?: ReadonlyMap<string, string>
  readonly hidePoppedOutWorkspaces?: boolean
  readonly windowOwnership?: WindowOwnershipLookup
  readonly thisWindowKey?: string
  readonly relayedWslCopies?: RelayedWslCopies
  /** A popped-out window lists what it holds, whatever hides it in the main window. */
  readonly projectWindowScope?: ProjectWindowScope
  readonly ignoreProjectFilter?: boolean
}

/** The main window lists these, and a popped-out sidebar the ones it holds; project and tab windows list none. */
export function listsThreadHomes(scope: ProjectWindowScope | undefined): boolean {
  return scope === undefined || scope.kind === 'workspace'
}

/** The Classic sidebar lists terminals without a project, but not chats. */
export function isListedThreadHome(unified: boolean, folder: FolderWorkspace): boolean {
  return (
    isThreadHomeRequestOrGroup(folder.projectGroupId) &&
    (unified || isStandaloneTerminalWorktree(getFolderWorkspaceWorktree(folder)))
  )
}

/** The folder older versions shared, still under the name the list gives it. It never gets a "No project" row. */
export function isSharedThreadHome(
  worktree: Worktree,
  listedName: string = SHARED_THREAD_HOME_NAME
): boolean {
  return (
    isThreadHomeWorktree(worktree) &&
    worktree.displayName === listedName &&
    worktree.pendingFirstAgentMessageRename !== false &&
    !isThreadWorktree(worktree)
  )
}

/** Each computer's folder for threads without a project, while something is open in it. Main sends
 *  these without their project group, so no heading lists them. */
export function selectListedThreadHomes(
  state: Pick<
    AppState,
    | 'repos'
    | 'filterRepoIds'
    | 'visibleWorkspaceHostIds'
    | 'workspaceHostScope'
    | 'folderWorkspaces'
    | 'unifiedTabsByWorktree'
    | 'activeWorkspaceKey'
    | 'settings'
  > &
    Partial<Pick<AppState, 'hideWorkspacesFromOtherDevices' | 'hidePoppedOutWorkspaces'>>,
  options?: ListedThreadHomesOptions
): FolderWorkspace[] {
  const unified = state.settings?.experimentalUnifiedSidebar === true
  const threadHomes = selectFolderWorkspaces(state).filter(
    (folder) =>
      isListedThreadHome(unified, folder) &&
      // Its tabs stand for it, so without one there is nothing to list.
      ((state.unifiedTabsByWorktree[folderWorkspaceKey(folder.id)]?.length ?? 0) > 0 ||
        !isSharedThreadHome(getFolderWorkspaceWorktree(folder)))
  )
  if (threadHomes.length === 0) {
    return threadHomes
  }
  if (options?.projectWindowScope) {
    return scopeFolderWorkspacesForProjectWindow({
      scope: options.projectWindowScope,
      folderWorkspaces: threadHomes,
      projectGroups: [],
      scopedRepos: []
    }).scopedFolderWorkspaces
  }
  // A saved filter may name only projects that are gone or hidden.
  const filterRepoIds =
    options?.ignoreProjectFilter || state.filterRepoIds.length === 0
      ? []
      : withoutHiddenFilterRepoIds(
          state.filterRepoIds,
          indexHiddenProjects(state.repos, LOCAL_EXECUTION_HOST_ID)
        )
  if (filterRepoIds.length > 0 && state.repos.some(({ id }) => filterRepoIds.includes(id))) {
    return []
  }
  const hostIds = getVisibleSidebarHostIdSet(
    state.visibleWorkspaceHostIds,
    state.workspaceHostScope
  )
  const hideOtherDevices =
    options?.hideWorkspacesFromOtherDevices ?? state.hideWorkspacesFromOtherDevices === true
  const pairedDevices = hideOtherDevices
    ? (options?.pairedDeviceIdsByEnvironment ?? EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT)
    : undefined
  const hidePoppedOut = options?.hidePoppedOutWorkspaces ?? state.hidePoppedOutWorkspaces === true
  const homes = threadHomes.filter(
    (folder) =>
      !folder.isArchived &&
      hostIds?.has(getFolderWorkspaceWorktreeHostId(folder)) !== false &&
      (!pairedDevices || !isFolderWorkspaceFromOtherDevice(folder, pairedDevices)) &&
      isThreadHomeOpen(state, folderWorkspaceKey(folder.id))
  )
  const inThisWindow = new Set(
    withoutPoppedOutFolderWorkspaces(homes, true, options?.windowOwnership, options?.thisWindowKey)
  )
  const kept = homes.filter(
    (folder) =>
      inThisWindow.has(folder) ||
      // The marker of the shared folder would be one more "No project" card.
      (!hidePoppedOut && !isSharedThreadHome(getFolderWorkspaceWorktree(folder)))
  )
  return [
    ...withoutRelayedWslCopies(kept, getFolderWorkspaceHostIdentity, options?.relayedWslCopies)
  ]
}

/** A card for each folder of such threads. They have no heading, so they lead their list. */
function buildNoProjectRows(args: {
  homes: readonly FolderWorkspace[]
  collapsedGroups: ReadonlySet<string>
  hostOptions: readonly Pick<HostSectionOption, 'id' | 'label'>[]
  omitHostLabel?: boolean
}): HostSectionRow[] {
  const { homes, collapsedGroups, hostOptions, omitHostLabel = false } = args
  const spansHosts = new Set(homes.map(getFolderWorkspaceWorktreeHostId)).size > 1
  return homes.map((folder) => {
    const hostId = getFolderWorkspaceWorktreeHostId(folder)
    const showHostLabel =
      !omitHostLabel &&
      (spansHosts || (hostOptions.length > 1 && hostId !== LOCAL_EXECUTION_HOST_ID))
    return buildFolderWorkspaceRow(
      {
        folderWorkspace: folder,
        projectGroup: {
          id: folder.projectGroupId,
          name: folder.name,
          parentPath: null,
          parentGroupId: null,
          createdFrom: 'manual',
          tabOrder: 0,
          isCollapsed: false,
          color: null,
          createdAt: 0,
          updatedAt: 0
        }
      },
      0,
      undefined,
      {
        collapsedGroups,
        hostContextLabel: showHostLabel
          ? hostOptions.find(({ id }) => id === hostId)?.label
          : undefined
      }
    )
  })
}

/** Puts threads without a project above every heading, or first in their own host's section. */
export function mergeNoProjectRows(args: {
  rows: HostSectionRow[]
  homes: readonly FolderWorkspace[]
  collapsedGroups: ReadonlySet<string>
  hostOptions: readonly HostSectionOption[]
  forceCollapseHosts?: boolean
  workspaceHostOrder?: readonly ExecutionHostId[]
}): HostSectionRow[] {
  const { rows, homes, collapsedGroups, hostOptions } = args
  if (homes.length === 0) {
    return rows
  }
  const otherWindowsIndex = rows.findIndex(
    (row) => row.type === 'header' && row.key === OTHER_WINDOWS_GROUP_KEY
  )
  const end = otherWindowsIndex === -1 ? rows.length : otherWindowsIndex
  const existing = new Set<ExecutionHostId>()
  for (let i = 0; i < end; i++) {
    const row = rows[i]
    if (row.type === 'host-header') {
      existing.add(row.hostId)
    }
  }
  if (!existing.size) {
    return [...buildNoProjectRows({ homes, collapsedGroups, hostOptions }), ...rows]
  }
  const homesByHost = groupedBy(homes, getFolderWorkspaceWorktreeHostId)
  const options = new Map(hostOptions.map((host) => [host.id, host]))
  const ids = new Set([
    ...(args.workspaceHostOrder ?? []),
    ...options.keys(),
    ...existing,
    ...homesByHost.keys()
  ])
  const order = new Map([...ids].map((id, index) => [id, index]))
  const rank = (id: ExecutionHostId) => order.get(id) ?? ids.size
  const missing = [...ids].filter((id) => homesByHost.has(id) && !existing.has(id))
  const merged: HostSectionRow[] = []
  const appendHost = (row: HostHeaderRow): void => {
    const hostHomes = homesByHost.get(row.hostId)
    if (!hostHomes) {
      merged.push(row)
      return
    }
    merged.push({ ...row, count: row.count + hostHomes.length })
    if (!row.collapsed) {
      merged.push(
        ...buildNoProjectRows({
          homes: hostHomes,
          collapsedGroups,
          hostOptions,
          omitHostLabel: true
        })
      )
    }
  }
  const appendMissing = (hostId: ExecutionHostId): void => {
    const { id, ...host } =
      options.get(hostId) ?? getFallbackHost(hostId, getLocalExecutionHostLabel())
    const key = `host:${id}`
    const collapsed = args.forceCollapseHosts || collapsedGroups.has(key)
    appendHost({
      ...host,
      type: 'host-header',
      key,
      hostId: id,
      collapsed,
      count: 0,
      ...(collapsed && !args.forceCollapseHosts ? { collapsedHeaderKeys: [] } : {})
    })
  }
  let next = 0
  for (let i = 0; i < end; i++) {
    const row = rows[i]
    if (row.type !== 'host-header') {
      merged.push(row)
      continue
    }
    while (next < missing.length && rank(missing[next]) < rank(row.hostId)) {
      appendMissing(missing[next++])
    }
    appendHost(row)
  }
  while (next < missing.length) {
    appendMissing(missing[next++])
  }
  for (let i = end; i < rows.length; i++) {
    merged.push(rows[i])
  }
  return merged
}
