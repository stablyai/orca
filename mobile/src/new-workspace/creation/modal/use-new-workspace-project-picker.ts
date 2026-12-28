import { useMemo, useState } from 'react'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'
import {
  PROJECT_PICKER_SECTION_THRESHOLD,
  getRecentNewWorkspaceProjectIds,
  orderNewWorkspaceProjectsByIds,
  type NewWorkspaceProjectActivity,
  type NewWorkspaceProjectOption
} from '../../source-selection/presentation/new-workspace-project-targets'

export function useNewWorkspaceProjectPicker(args: {
  projectPickerItems: NewWorkspaceProjectOption<MobileWorkspaceRepo>[]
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
