import { useCallback, useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  canHidePoppedOut,
  currentWindowKey
} from '@/lib/workspace/ownership/window-ownership-client'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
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
// What main calls the folder until the user renames it; "Home" is also a project's name.
const HOME_NAME = 'Home'

/** Folders as the Unified sidebar names them: the one for threads without a project is "No project". */
export function useNamedFolders(folders: readonly FolderWorkspace[]): readonly FolderWorkspace[] {
  const label = useTranslate()('startPage.noProject', 'No project')
  const enabled = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalUnifiedSidebar === true
  )
  return useMemo(
    () =>
      enabled
        ? folders.map((folder) =>
            folder.name === HOME_NAME && isThreadHomeRequestOrGroup(folder.projectGroupId)
              ? { ...folder, name: label }
              : folder
          )
        : folders,
    [enabled, folders, label]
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
        'activeWorkspaceKey'
      ],
      useShallow(selectHomes),
      NONE
    )
  )
}

/** Ends the card list with "No project" while such a thread exists. */
export function useNoProjectRows({
  enabled,
  marked: { markedSectionRows, projectCollapseKeys },
  folderWorkspaces,
  collapsedGroups,
  hostOptions,
  hidePoppedOut = false,
  hideWorkspacesFromOtherDevices = false
}: {
  /** Main window, Unified sidebar on; else everything stays as given. */
  enabled: boolean
  marked: ReturnType<typeof useMarkedSidebarRows>
  folderWorkspaces: readonly FolderWorkspace[]
  hidePoppedOut?: boolean
  hideWorkspacesFromOtherDevices?: boolean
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
  const filterOptions = useMemo<ListedThreadHomesOptions>(
    () => ({
      hideWorkspacesFromOtherDevices,
      pairedDeviceIdsByEnvironment,
      hidePoppedOutWorkspaces: effectiveHidePoppedOut,
      windowOwnership: ownershipIndex,
      thisWindowKey
    }),
    [
      hideWorkspacesFromOtherDevices,
      pairedDeviceIdsByEnvironment,
      effectiveHidePoppedOut,
      ownershipIndex,
      thisWindowKey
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
        homes.length > 0 && projectCollapseKeys.length > 0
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
    markedSectionRows,
    projectCollapseKeys,
    folderWorkspaces,
    label,
    collapsedGroups,
    hostOptions
  ])
}
