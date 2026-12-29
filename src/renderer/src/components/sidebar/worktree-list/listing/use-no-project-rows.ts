import { useCallback, useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  canHidePoppedOut,
  currentWindowKey
} from '@/lib/workspace/ownership/window-ownership-client'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { useRelayedWslCopies } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-copies-in-use'
import { useShallow } from '@/store/shallow'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useRuntimeStatusesViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { AppState } from '@/store/types'
import {
  useAppStoreFieldsWhen,
  useAppStoreKey,
  useAppStoreKeyWhen
} from '@/store/use-app-store-keys'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { isThreadHomeRequestOrGroup } from '#shared/folder-workspaces/thread-home'
import type { ProjectWindowScope } from '#shared/sidebar-list/project-window-scope'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  getPairedDeviceIdsByEnvironment
} from '#shared/workspace-view/workspace-creator-visibility'
import type { useMarkedSidebarRows } from './use-marked-sidebar-rows'
import {
  mergeNoProjectRows,
  NO_PROJECT_GROUP_KEY,
  selectListedThreadHomes,
  type ListedThreadHomesOptions
} from './no-project-rows'

const NONE: FolderWorkspace[] = []
const EMPTY_ENVIRONMENTS: AppState['runtimeEnvironments'] = []
const EMPTY_RUNTIME_STATUSES: RuntimeStatuses = new Map()
const identity = <T>(value: T): T => value
// What main calls such a folder until it is renamed; "Home" is the one older versions shared.
const HOME_NAME = 'Home'
const THREAD_NAME = 'New thread'

/** Folders as the Unified sidebar names them, in the user's language. */
export function useNamedFolders(folders: readonly FolderWorkspace[]): readonly FolderWorkspace[] {
  const t = useTranslate()
  const home = t('startPage.noProject', 'No project')
  const thread = t('threads.untitled', 'New thread')
  const enabled = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalUnifiedSidebar === true
  )
  return useMemo(
    () =>
      enabled
        ? folders.map((folder) => {
            const name =
              folder.name === HOME_NAME ? home : folder.name === THREAD_NAME ? thread : folder.name
            return name !== folder.name && isThreadHomeRequestOrGroup(folder.projectGroupId)
              ? { ...folder, name }
              : folder
          })
        : folders,
    [enabled, folders, home, thread]
  )
}

/** Each computer's folder for threads without a project, while a list shows it. */
export function useListedThreadHomes(
  enabled = true,
  options?: ListedThreadHomesOptions
): readonly FolderWorkspace[] {
  const selectHomes = useCallback(
    (
      state: Pick<
        AppState,
        | 'repos'
        | 'filterRepoIds'
        | 'visibleWorkspaceHostIds'
        | 'workspaceHostScope'
        | 'folderWorkspaces'
        | 'unifiedTabsByWorktree'
        | 'activeWorkspaceKey'
        | 'hideWorkspacesFromOtherDevices'
        | 'hidePoppedOutWorkspaces'
      >
    ) => selectListedThreadHomes(state, options),
    [options]
  )
  return useNamedFolders(
    useAppStoreFieldsWhen(
      enabled,
      [
        'repos',
        'filterRepoIds',
        'visibleWorkspaceHostIds',
        'workspaceHostScope',
        'folderWorkspaces',
        'unifiedTabsByWorktree',
        'activeWorkspaceKey',
        'hideWorkspacesFromOtherDevices',
        'hidePoppedOutWorkspaces'
      ],
      useShallow(selectHomes),
      NONE
    )
  )
}

/** Ends the card list with "No project" while such a thread exists. */
export function useNoProjectRows({
  enabled,
  marked: { markedSectionRows, projectCollapseKeys, canCollapseProjects },
  folderWorkspaces,
  collapsedGroups,
  hostOptions,
  hidePoppedOut = false,
  hideWorkspacesFromOtherDevices = false,
  projectWindowScope
}: {
  /** From `listsThreadHomes`; else everything stays as given. */
  enabled: boolean
  marked: ReturnType<typeof useMarkedSidebarRows>
  folderWorkspaces: readonly FolderWorkspace[]
  hidePoppedOut?: boolean
  hideWorkspacesFromOtherDevices?: boolean
  projectWindowScope?: ProjectWindowScope
} & Pick<Parameters<typeof mergeNoProjectRows>[0], 'collapsedGroups' | 'hostOptions'>) {
  const t = useTranslate()
  const ownershipIndex = useWindowOwnershipIndex()
  const thisWindowKey = currentWindowKey()
  const effectiveHidePoppedOut =
    hidePoppedOut && canHidePoppedOut({ effectiveWindowKey: thisWindowKey })
  const needsOtherDevices = enabled && hideWorkspacesFromOtherDevices
  const runtimeEnvironments = useAppStoreKeyWhen(
    needsOtherDevices,
    'runtimeEnvironments',
    identity,
    EMPTY_ENVIRONMENTS
  )
  const selectRuntimeStatuses = useCallback(
    (statuses: RuntimeStatuses) => (needsOtherDevices ? statuses : EMPTY_RUNTIME_STATUSES),
    [needsOtherDevices]
  )
  const runtimeStatuses = useRuntimeStatusesViewSelector(selectRuntimeStatuses)
  const pairedDeviceIdsByEnvironment = useMemo(
    () =>
      needsOtherDevices
        ? getPairedDeviceIdsByEnvironment(runtimeEnvironments, runtimeStatuses)
        : EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
    [needsOtherDevices, runtimeEnvironments, runtimeStatuses]
  )
  const relayedWslCopies = useRelayedWslCopies()
  const filterOptions = useMemo<ListedThreadHomesOptions>(
    () => ({
      hideWorkspacesFromOtherDevices,
      pairedDeviceIdsByEnvironment,
      hidePoppedOutWorkspaces: effectiveHidePoppedOut,
      windowOwnership: ownershipIndex,
      thisWindowKey,
      relayedWslCopies,
      projectWindowScope
    }),
    [
      hideWorkspacesFromOtherDevices,
      pairedDeviceIdsByEnvironment,
      effectiveHidePoppedOut,
      ownershipIndex,
      thisWindowKey,
      relayedWslCopies,
      projectWindowScope
    ]
  )
  const homes = useListedThreadHomes(enabled, filterOptions)
  const label = t('startPage.noProject', 'No project')
  return useMemo(() => {
    if (!enabled) {
      return {
        sectionRows: markedSectionRows,
        projectCollapseKeys,
        listedFolders: folderWorkspaces
      }
    }
    return {
      sectionRows: mergeNoProjectRows({
        rows: markedSectionRows,
        homes,
        label,
        collapsedGroups,
        hostOptions
      }),
      projectCollapseKeys:
        homes.length > 0 && canCollapseProjects
          ? [...projectCollapseKeys, NO_PROJECT_GROUP_KEY]
          : projectCollapseKeys,
      listedFolders: [
        ...folderWorkspaces.filter((folder) => !isThreadHomeRequestOrGroup(folder.projectGroupId)),
        ...homes
      ]
    }
  }, [
    enabled,
    homes,
    canCollapseProjects,
    markedSectionRows,
    projectCollapseKeys,
    folderWorkspaces,
    label,
    collapsedGroups,
    hostOptions
  ])
}
