import { useMemo, useState } from 'react'
import type { ExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { getProjectIdentityKey } from '../../../../../src/shared/project/host-setup/project-host-setup-projection'
import type { Translate } from '../../../i18n/mobile-i18n'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'
import {
  PROJECT_PICKER_SECTION_THRESHOLD,
  buildNewWorkspaceProjectOptions,
  buildNewWorkspaceRunTargetOptions,
  getNewWorkspaceRunTarget,
  getRecentNewWorkspaceProjectIds,
  orderNewWorkspaceProjectsByIds,
  type NewWorkspaceProjectActivity
} from '../../source-selection/presentation/new-workspace-project-targets'

export function useNewWorkspaceProjectPicker(args: {
  repos: readonly MobileWorkspaceRepo[]
  groupCount: number
  selectedRepo: MobileWorkspaceRepo | null
  preferredProjectHostId: ExecutionHostId | null
  projectActivity: readonly NewWorkspaceProjectActivity[] | undefined
  projectDrawerOpen: boolean
  hostPlatform: NodeJS.Platform | null
  hostLabelById: ReadonlyMap<ExecutionHostId, string> | undefined
  t: Translate
}) {
  const {
    repos,
    groupCount,
    selectedRepo,
    preferredProjectHostId,
    projectActivity,
    projectDrawerOpen,
    hostPlatform,
    hostLabelById,
    t
  } = args

  const baseProjectPickerItems = useMemo(
    () => buildNewWorkspaceProjectOptions(repos, preferredProjectHostId, t),
    [preferredProjectHostId, repos, t]
  )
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

  const projectPickerItems = useMemo(
    () =>
      longListActive
        ? orderNewWorkspaceProjectsByIds(baseProjectPickerItems, recentProjectIds)
        : baseProjectPickerItems,
    [baseProjectPickerItems, longListActive, recentProjectIds]
  )
  const selectedProjectId = selectedRepo ? getProjectIdentityKey(selectedRepo) : null
  const selectedProject =
    projectPickerItems.find((project) => project.id === selectedProjectId) ?? null
  const runTargetPickerItems = useMemo(
    () =>
      buildNewWorkspaceRunTargetOptions(repos, selectedProjectId, t, hostPlatform, hostLabelById),
    [hostLabelById, hostPlatform, repos, selectedProjectId, t]
  )
  const selectedRunTarget = selectedRepo
    ? getNewWorkspaceRunTarget(selectedRepo, t, hostPlatform, hostLabelById)
    : null

  return {
    projectPickerItems,
    recentProjectIds,
    selectedProjectId,
    selectedProject,
    runTargetPickerItems,
    selectedRunTarget
  }
}
