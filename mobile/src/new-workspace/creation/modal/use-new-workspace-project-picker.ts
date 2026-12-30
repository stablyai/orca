import { useMemo, useState } from 'react'
import type { Translate } from '../../../i18n/mobile-i18n'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'
import type { NewWorkspaceProjectOption } from '../../source-selection/presentation/new-workspace-project-targets'
import {
  PROJECT_PICKER_SECTION_THRESHOLD,
  buildNewWorkspaceProjectSections,
  getRecentNewWorkspaceProjectIds,
  orderNewWorkspaceProjectsByIds,
  type NewWorkspaceProjectActivity
} from '../../source-selection/presentation/new-workspace-project-recency'
import type { NewWorkspaceGroupOption } from './use-new-workspace-group-target'

export function useNewWorkspaceProjectPicker(args: {
  projectPickerItems: readonly NewWorkspaceProjectOption<MobileWorkspaceRepo>[]
  repos: readonly MobileWorkspaceRepo[]
  groupCount: number
  projectActivity: readonly NewWorkspaceProjectActivity[] | undefined
  projectDrawerOpen: boolean
}) {
  const {
    projectPickerItems: baseProjectPickerItems,
    repos,
    groupCount,
    projectActivity,
    projectDrawerOpen
  } = args

  const isLongList = baseProjectPickerItems.length + groupCount >= PROJECT_PICKER_SECTION_THRESHOLD
  const [wasOpen, setWasOpen] = useState(projectDrawerOpen)
  const [longListActive, setLongListActive] = useState(projectDrawerOpen && isLongList)
  // Snapshot recency on open (and once if late-arriving repos cross the threshold) so rows never jump mid-tap.
  const [recentProjectIds, setRecentProjectIds] = useState<readonly string[]>(() =>
    projectDrawerOpen && isLongList
      ? getRecentNewWorkspaceProjectIds(baseProjectPickerItems, repos, projectActivity ?? [])
      : []
  )
  if (projectDrawerOpen && !wasOpen) {
    setWasOpen(true)
    setLongListActive(isLongList)
    setRecentProjectIds(
      isLongList
        ? getRecentNewWorkspaceProjectIds(baseProjectPickerItems, repos, projectActivity ?? [])
        : []
    )
  } else if (!projectDrawerOpen && wasOpen) {
    setWasOpen(false)
  } else if (projectDrawerOpen && !longListActive && isLongList) {
    setLongListActive(true)
    setRecentProjectIds(
      getRecentNewWorkspaceProjectIds(baseProjectPickerItems, repos, projectActivity ?? [])
    )
  }

  const orderedProjectPickerItems = useMemo(
    () =>
      longListActive && isLongList
        ? orderNewWorkspaceProjectsByIds(baseProjectPickerItems, recentProjectIds)
        : baseProjectPickerItems,
    [baseProjectPickerItems, isLongList, longListActive, recentProjectIds]
  )

  return { orderedProjectPickerItems, recentProjectIds }
}

/** The Project drawer's rows and their Recent / Projects / Folders grouping. */
export function useNewWorkspaceProjectSections(
  projectPickerItems: readonly NewWorkspaceProjectOption<MobileWorkspaceRepo>[],
  groupPickerItems: readonly NewWorkspaceGroupOption[],
  recentProjectIds: readonly string[],
  t: Translate
) {
  const items = useMemo(
    () => [...projectPickerItems, ...groupPickerItems],
    [groupPickerItems, projectPickerItems]
  )
  const sections = useMemo(
    () =>
      buildNewWorkspaceProjectSections({
        // Only the sections follow recency: search keeps the catalog order its first match comes from.
        projectItems: orderNewWorkspaceProjectsByIds(projectPickerItems, recentProjectIds),
        groupItems: groupPickerItems,
        recentProjectIds,
        labels: {
          recent: t('components.newWorktreeModalDrawers.recentProjects', 'Recent'),
          projects: t('components.newWorktreeModalDrawers.allProjects', 'Projects'),
          folders: t('components.newWorktreeModalDrawers.folderProjects', 'Folders')
        }
      }),
    [groupPickerItems, projectPickerItems, recentProjectIds, t]
  )
  return { items, sections }
}
