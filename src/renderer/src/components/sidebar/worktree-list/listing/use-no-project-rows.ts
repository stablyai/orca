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
import { getFolderWorkspaceHostIdentity } from '#shared/folder-workspaces/folder-workspace-worktree'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import {
  isThreadHomeRequestOrGroup,
  UNNAMED_THREAD_HOME
} from '#shared/folder-workspaces/thread-home'
import type { HostSectionRow } from '#shared/sidebar-list/hosts/host-section-rows'
import type { ProjectWindowScope } from '#shared/sidebar-list/project-window-scope'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  getPairedDeviceIdsByEnvironment
} from '#shared/workspace-view/workspace-creator-visibility'
import {
  mergeNoProjectRows,
  selectListedThreadHomes,
  SHARED_THREAD_HOME_NAME,
  type ListedThreadHomesOptions
} from './no-project-rows'

const NONE: FolderWorkspace[] = []
const EMPTY_ENVIRONMENTS: AppState['runtimeEnvironments'] = []
const EMPTY_RUNTIME_STATUSES: RuntimeStatuses = new Map()
const identity = <T>(value: T): T => value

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
            if (folder.pendingFirstAgentMessageRename === false) {
              return folder
            }
            const name =
              folder.name === SHARED_THREAD_HOME_NAME
                ? home
                : folder.name === UNNAMED_THREAD_HOME
                  ? thread
                  : folder.name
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

/** Starts the card list with the threads that have no project. */
export function useNoProjectRows({
  activityMatches,
  enabled,
  rows,
  folderWorkspaces,
  collapsedGroups,
  hostOptions,
  forceCollapseHosts,
  workspaceHostOrder,
  hidePoppedOut = false,
  hideWorkspacesFromOtherDevices = false,
  projectWindowScope
}: {
  activityMatches?: ReadonlySet<string>
  /** From `listsThreadHomes`; else everything stays as given. */
  enabled: boolean
  rows: HostSectionRow[]
  folderWorkspaces: readonly FolderWorkspace[]
  hidePoppedOut?: boolean
  hideWorkspacesFromOtherDevices?: boolean
  projectWindowScope?: ProjectWindowScope
} & Pick<
  Parameters<typeof mergeNoProjectRows>[0],
  'collapsedGroups' | 'hostOptions' | 'forceCollapseHosts' | 'workspaceHostOrder'
>) {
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
  const allHomes = useListedThreadHomes(enabled, filterOptions)
  const homes = useMemo(
    () =>
      activityMatches
        ? allHomes.filter((folder) => activityMatches.has(getFolderWorkspaceHostIdentity(folder)))
        : allHomes,
    [allHomes, activityMatches]
  )
  const baseFolders = useMemo(
    () =>
      activityMatches
        ? folderWorkspaces.filter((folder) =>
            activityMatches.has(getFolderWorkspaceHostIdentity(folder))
          )
        : folderWorkspaces,
    [folderWorkspaces, activityMatches]
  )
  const listedFolders = useMemo(
    () =>
      enabled
        ? [
            ...baseFolders.filter((folder) => !isThreadHomeRequestOrGroup(folder.projectGroupId)),
            ...homes
          ]
        : baseFolders,
    [enabled, baseFolders, homes]
  )
  const sectionRows = useMemo(
    () =>
      mergeNoProjectRows({
        rows,
        homes,
        collapsedGroups,
        hostOptions,
        forceCollapseHosts,
        workspaceHostOrder
      }),
    [rows, homes, collapsedGroups, hostOptions, forceCollapseHosts, workspaceHostOrder]
  )
  return { sectionRows, listedFolders }
}
