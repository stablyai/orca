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
import {
  isThreadHomeRequestOrGroup,
  THREAD_HOME_REQUEST
} from '#shared/folder-workspaces/thread-home'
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
import {
  getProjectGroupHeaderKey,
  OTHER_WINDOWS_GROUP_KEY
} from '#shared/sidebar-list/sections/group-keys'
import { buildFolderWorkspaceRow } from '#shared/sidebar-list/sections/row-builders'
import { withoutPoppedOutFolderWorkspaces } from '#shared/sidebar-list/windows/popped-out-workspace-filter'
import type { WindowOwnershipLookup } from '#shared/window-ownership/window-ownership-lookup'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  isFolderWorkspaceFromOtherDevice
} from '#shared/workspace-view/workspace-creator-visibility'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

/** Named like a project group's heading, so collapse all and reveal treat it as one. */
export const NO_PROJECT_GROUP_KEY = getProjectGroupHeaderKey(THREAD_HOME_REQUEST)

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
 *  these without their project group, so no other heading lists them. Unified sidebar only. */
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
  if (options?.projectWindowScope) {
    return scopeFolderWorkspacesForProjectWindow({
      scope: options.projectWindowScope,
      folderWorkspaces: threadHomes,
      projectGroups: [],
      scopedRepos: []
    }).scopedFolderWorkspaces
  }
  // A saved filter may name only projects that are gone or hidden.
  const filterRepoIds = options?.ignoreProjectFilter
    ? []
    : withoutHiddenFilterRepoIds(
        state.filterRepoIds,
        indexHiddenProjects(state.repos, LOCAL_EXECUTION_HOST_ID)
      )
  if (state.repos.some(({ id }) => filterRepoIds.includes(id))) {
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

/** The heading that ends the card list, with a card for each folder of such threads. */
export function buildNoProjectRows(args: {
  homes: readonly FolderWorkspace[]
  label: string
  collapsedGroups: ReadonlySet<string>
  hostOptions: readonly Pick<HostSectionOption, 'id' | 'label'>[]
  omitHostLabel?: boolean
  headerHostId?: ExecutionHostId
  repeatedHeader?: boolean
}): HostSectionRow[] {
  const {
    homes,
    label,
    collapsedGroups,
    hostOptions,
    omitHostLabel = false,
    headerHostId,
    repeatedHeader = false
  } = args
  const spansHosts = new Set(homes.map(getFolderWorkspaceWorktreeHostId)).size > 1
  return [
    {
      type: 'header',
      key: NO_PROJECT_GROUP_KEY,
      label,
      count: homes.length,
      icon: { kind: 'project' },
      ...(headerHostId ? { hostId: headerHostId } : {}),
      ...(repeatedHeader ? { repeated: true } : {})
    },
    ...(collapsedGroups.has(NO_PROJECT_GROUP_KEY) ? [] : homes).map((folder) => {
      const hostId = getFolderWorkspaceWorktreeHostId(folder)
      const showHostLabel =
        !omitHostLabel &&
        (spansHosts || (hostOptions.length > 1 && hostId !== LOCAL_EXECUTION_HOST_ID))
      return buildFolderWorkspaceRow(
        {
          folderWorkspace: folder,
          projectGroup: {
            id: folder.projectGroupId,
            name: label,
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
  ]
}

/** Places "No project" rows inside their own host section when host headers split the list. */
export function mergeNoProjectRows(args: {
  rows: readonly HostSectionRow[]
  homes: readonly FolderWorkspace[]
  label: string
  collapsedGroups: ReadonlySet<string>
  hostOptions: readonly HostSectionOption[]
}): HostSectionRow[] {
  const { rows, homes, label, collapsedGroups, hostOptions } = args
  if (homes.length === 0) {
    return [...rows]
  }
  const otherWindowsIndex = rows.findIndex(
    (row) => row.type === 'header' && row.key === OTHER_WINDOWS_GROUP_KEY
  )
  const mainRows = otherWindowsIndex === -1 ? rows : rows.slice(0, otherWindowsIndex)
  const otherWindowsTail = otherWindowsIndex === -1 ? [] : rows.slice(otherWindowsIndex)
  if (!mainRows.some((row) => row.type === 'host-header')) {
    return [
      ...mainRows,
      ...buildNoProjectRows({ homes, label, collapsedGroups, hostOptions }),
      ...otherWindowsTail
    ]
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
  const merged: HostSectionRow[] = []
  let emittedHeader = false
  let currentHostHeaderIndex = -1
  let currentHostHeader: HostHeaderRow | null = null
  const flushCurrentHost = (): void => {
    if (!currentHostHeader) {
      return
    }
    const hostHomes = homesByHost.get(currentHostHeader.hostId)
    if (!hostHomes) {
      return
    }
    homesByHost.delete(currentHostHeader.hostId)
    merged[currentHostHeaderIndex] = {
      ...currentHostHeader,
      count: currentHostHeader.count + hostHomes.length,
      ...(currentHostHeader.collapsed && currentHostHeader.collapsedHeaderKeys
        ? {
            collapsedHeaderKeys: [...currentHostHeader.collapsedHeaderKeys, NO_PROJECT_GROUP_KEY]
          }
        : {})
    }
    if (currentHostHeader.collapsed) {
      return
    }
    merged.push(
      ...buildNoProjectRows({
        homes: hostHomes,
        label,
        collapsedGroups,
        hostOptions,
        omitHostLabel: true,
        headerHostId: currentHostHeader.hostId,
        repeatedHeader: emittedHeader
      })
    )
    emittedHeader = true
  }
  const sections = [...mainRows]
  const order = new Map(hostOptions.map((host, index) => [host.id, index]))
  for (const [index, host] of hostOptions.entries()) {
    if (
      !homesByHost.has(host.id) ||
      sections.some((row) => row.type === 'host-header' && row.hostId === host.id)
    ) {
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

    const before = sections.findIndex(
      (row) => row.type === 'host-header' && (order.get(row.hostId) ?? -1) > index
    )
    sections.splice(before === -1 ? sections.length : before, 0, header)
  }
  for (const row of sections) {
    if (row.type === 'host-header') {
      flushCurrentHost()
      currentHostHeaderIndex = merged.length
      currentHostHeader = row
    }
    merged.push(row)
  }
  flushCurrentHost()
  for (const hostHomes of homesByHost.values()) {
    merged.push(
      ...buildNoProjectRows({
        homes: hostHomes,
        label,
        collapsedGroups,
        hostOptions,
        repeatedHeader: emittedHeader
      })
    )
    emittedHeader = true
  }
  if (otherWindowsTail.length > 0) {
    merged.push(...otherWindowsTail)
  }
  return merged
}
