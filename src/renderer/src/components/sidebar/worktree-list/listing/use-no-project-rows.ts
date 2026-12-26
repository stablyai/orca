import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useShallow } from '@/store/shallow'
import type { StartPageState } from '@/store/slices/ui/start-page-state'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { isThreadHomeRequestOrGroup } from '../../../../../../shared/folder-workspaces/thread-home'
import { isProjectlessDraft } from './start-page-draft-rows'
import type { useMarkedSidebarRows } from './use-marked-sidebar-rows'
import {
  buildNoProjectRows,
  NO_PROJECT_GROUP_KEY,
  selectListedThreadHomes
} from './no-project-rows'

const NONE: FolderWorkspace[] = []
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
export function useListedThreadHomes(enabled = true): readonly FolderWorkspace[] {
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
      useShallow(selectListedThreadHomes),
      NONE
    )
  )
}

/** Ends the card list with "No project" while such a thread or draft exists. */
export function useNoProjectRows({
  enabled,
  marked: { markedSectionRows, projectCollapseKeys },
  folderWorkspaces,
  drafts,
  collapsedGroups,
  hostOptions
}: {
  /** Main window, Unified sidebar on; else everything stays as given. */
  enabled: boolean
  marked: ReturnType<typeof useMarkedSidebarRows>
  folderWorkspaces: readonly FolderWorkspace[]
  drafts: readonly StartPageState[]
} & Pick<Parameters<typeof buildNoProjectRows>[0], 'collapsedGroups' | 'hostOptions'>) {
  const t = useTranslate()
  const homes = useListedThreadHomes(enabled)
  const draftCount = drafts.filter(isProjectlessDraft).length
  const label = t('startPage.noProject', 'No project')
  return useMemo(() => {
    if (!enabled) {
      return {
        sectionRows: markedSectionRows,
        projectCollapseKeys,
        listedFolders: folderWorkspaces
      }
    }
    const rows =
      homes.length + draftCount > 0
        ? buildNoProjectRows({ homes, draftCount, label, collapsedGroups, hostOptions })
        : []
    return {
      sectionRows: rows.length > 0 ? [...markedSectionRows, ...rows] : markedSectionRows,
      projectCollapseKeys:
        rows.length > 0 && projectCollapseKeys.length > 0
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
    draftCount,
    markedSectionRows,
    projectCollapseKeys,
    folderWorkspaces,
    label,
    collapsedGroups,
    hostOptions
  ])
}
