import type { AppState } from '@/store/types'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import {
  getFolderWorkspaceHostIdentity,
  getFolderWorkspaceWorktreeHostId
} from '#shared/folder-workspaces/folder-workspace-worktree'
import { isThreadHomeRequestOrGroup } from '#shared/folder-workspaces/thread-home'
import {
  withoutRelayedWslCopies,
  type RelayedWslCopies
} from '#shared/remote-runtime/relay/relayed-wsl-listed-copies'
import {
  indexHiddenProjects,
  withoutHiddenFilterRepoIds
} from '#shared/project/catalog/hidden-projects'
import { getVisibleSidebarHostIdSet } from '#shared/sidebar-list/hosts/host-filtering'
import type {
  HostHeaderRow,
  HostSectionOption,
  HostSectionRow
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
export function listsThreadHomes(
  settings: AppState['settings'],
  scope: ProjectWindowScope | undefined
): boolean {
  return (
    settings?.experimentalUnifiedSidebar === true &&
    (scope === undefined || scope.kind === 'workspace')
  )
}

export function isThreadHomeOpen(
  state: Pick<AppState, 'unifiedTabsByWorktree' | 'activeWorkspaceKey'>,
  key: string
): boolean {
  return state.activeWorkspaceKey === key || (state.unifiedTabsByWorktree[key]?.length ?? 0) > 0
}

/** Each computer's folder for threads without a project, while something is open in it. Main sends
 *  these without their project group, so no heading lists them. Unified sidebar only. */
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
  > &
    Partial<Pick<AppState, 'hideWorkspacesFromOtherDevices' | 'hidePoppedOutWorkspaces'>>,
  options?: ListedThreadHomesOptions
): FolderWorkspace[] {
  const threadHomes = selectFolderWorkspaces(state).filter(({ projectGroupId }) =>
    isThreadHomeRequestOrGroup(projectGroupId)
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
  return [
    ...withoutRelayedWslCopies(
      withoutPoppedOutFolderWorkspaces(
        homes,
        hidePoppedOut,
        options?.windowOwnership,
        options?.thisWindowKey
      ),
      getFolderWorkspaceHostIdentity,
      options?.relayedWslCopies
    )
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
  const homesByHost = new Map<ExecutionHostId, FolderWorkspace[]>()
  for (const folder of homes) {
    const hostId = getFolderWorkspaceWorktreeHostId(folder)
    const list = homesByHost.get(hostId)
    if (list) {
      list.push(folder)
    } else {
      homesByHost.set(hostId, [folder])
    }
  }
  const missing: HostHeaderRow[] = []
  const order = new Map(hostOptions.map((host, index) => [host.id, index]))
  for (const host of hostOptions) {
    if (!homesByHost.has(host.id) || existing.has(host.id)) {
      continue
    }
    const collapsed = collapsedGroups.has(`host:${host.id}`)
    const header: HostHeaderRow = {
      type: 'host-header',
      key: `host:${host.id}`,
      hostId: host.id,
      kind: host.kind,
      label: host.label,
      isDefaultLocalLabel: host.isDefaultLocalLabel,
      detail: host.detail,
      health: host.health,
      compatibility: host.compatibility,
      ...(host.blockedReason ? { blockedReason: host.blockedReason } : {}),
      ...(host.vmState ? { vmState: host.vmState } : {}),
      connectionStatus: host.connectionStatus,
      collapsed,
      count: 0,
      ...(collapsed ? { collapsedHeaderKeys: [] } : {})
    }

    missing.push(header)
  }
  const merged: HostSectionRow[] = []
  const appendHost = (row: HostHeaderRow): void => {
    const hostHomes = homesByHost.get(row.hostId)
    if (!hostHomes) {
      merged.push(row)
      return
    }
    homesByHost.delete(row.hostId)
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
  let next = 0
  for (let i = 0; i < end; i++) {
    const row = rows[i]
    if (row.type !== 'host-header') {
      merged.push(row)
      continue
    }
    const rank = order.get(row.hostId) ?? -1
    while (next < missing.length && order.get(missing[next].hostId)! < rank) {
      appendHost(missing[next++])
    }
    appendHost(row)
  }
  while (next < missing.length) {
    appendHost(missing[next++])
  }
  for (let i = end; i < rows.length; i++) {
    merged.push(rows[i])
  }
  if (!homesByHost.size) {
    return merged
  }
  const homesWithoutSection = [...homesByHost.values()].flat()
  return [
    ...buildNoProjectRows({ homes: homesWithoutSection, collapsedGroups, hostOptions }),
    ...merged
  ]
}
