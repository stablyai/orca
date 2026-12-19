import { useCallback, useMemo } from 'react'
import type { ExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { getProjectIdentityKey } from '../../../../../src/shared/project/host-setup/project-host-setup-projection'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'
import {
  buildNewWorkspaceProjectOptions,
  buildNewWorkspaceRunTargetOptions,
  getNewWorkspaceRunTarget
} from '../../source-selection/presentation/new-workspace-project-targets'

/** The form's projects and run targets, with each repo's host label for searching them. */
export function useNewWorktreeTargets(
  repos: MobileWorkspaceRepo[],
  selectedRepo: MobileWorkspaceRepo | null | undefined,
  hostPlatform: NodeJS.Platform | null,
  hostLabelById: ReadonlyMap<ExecutionHostId, string> | undefined,
  preferredProjectHostId: ExecutionHostId | null | undefined
) {
  const t = useMobileTranslation()
  const projectPickerItems = useMemo(
    () => buildNewWorkspaceProjectOptions(repos, preferredProjectHostId, t),
    [preferredProjectHostId, repos, t]
  )
  const selectedProjectId = selectedRepo ? getProjectIdentityKey(selectedRepo) : null
  const selectedProject =
    projectPickerItems.find((project) => project.id === selectedProjectId) ?? null
  const runTargetPickerItems = useMemo(
    () =>
      buildNewWorkspaceRunTargetOptions(repos, selectedProjectId, t, hostPlatform, hostLabelById),
    [hostLabelById, hostPlatform, repos, selectedProjectId, t]
  )
  const hostLabelFor = useCallback(
    (repo: MobileWorkspaceRepo) =>
      getNewWorkspaceRunTarget(repo, t, hostPlatform, hostLabelById).label,
    [hostLabelById, hostPlatform, t]
  )
  const selectedRunTarget = selectedRepo
    ? getNewWorkspaceRunTarget(selectedRepo, t, hostPlatform, hostLabelById)
    : null
  return {
    projectPickerItems,
    selectedProjectId,
    selectedProject,
    runTargetPickerItems,
    hostLabelFor,
    selectedRunTarget
  }
}
