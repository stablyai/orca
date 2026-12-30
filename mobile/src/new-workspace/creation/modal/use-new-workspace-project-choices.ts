import { useMemo } from 'react'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../src/shared/execution-host/execution-host'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import {
  buildNewWorkspaceProjectOptions,
  buildNewWorkspaceRunTargetOptions,
  getNewWorkspaceRunTarget,
  getSelectedNewWorkspaceProjectOption
} from '../../source-selection/presentation/new-workspace-project-targets'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'
import { groupRunTarget } from './use-new-workspace-group-target'

/** The projects to pick from, and the computers the picked one can run on. */
export function useNewWorkspaceProjectChoices(args: {
  repos: readonly MobileWorkspaceRepo[]
  selectedRepo: MobileWorkspaceRepo | null
  group: Parameters<typeof groupRunTarget>[0] | null
  preferredHostId: ExecutionHostId | null | undefined
  hostPlatform: NodeJS.Platform | null
  hostLabelById: ReadonlyMap<ExecutionHostId, string> | undefined
}) {
  const t = useMobileTranslation()
  const { repos, selectedRepo, group, preferredHostId, hostPlatform, hostLabelById } = args
  const projectPickerItems = useMemo(
    () => buildNewWorkspaceProjectOptions(repos, preferredHostId, t, hostLabelById),
    [hostLabelById, preferredHostId, repos, t]
  )
  const selectedProject = getSelectedNewWorkspaceProjectOption(projectPickerItems, selectedRepo)
  const runTargetPickerItems = useMemo(
    () => buildNewWorkspaceRunTargetOptions(repos, selectedRepo, t, hostPlatform, hostLabelById),
    [hostLabelById, hostPlatform, repos, selectedRepo, t]
  )
  const selectedRunTarget = selectedRepo
    ? getNewWorkspaceRunTarget(selectedRepo, t, hostPlatform, hostLabelById)
    : null
  const shownRunTarget = group
    ? groupRunTarget(group, t, hostPlatform, hostLabelById)
    : selectedRunTarget
  // From every checkout: the picker's list keeps one per project, maybe a remote one.
  const localRepo =
    repos.find((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID) ?? null
  return { projectPickerItems, selectedProject, runTargetPickerItems, shownRunTarget, localRepo }
}
