import { useCallback, useMemo } from 'react'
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
  getSelectedNewWorkspaceProjectOption,
  type NewWorkspaceProjectOption
} from '../../source-selection/presentation/new-workspace-project-targets'
import {
  newWorkspaceProjectHostRowId,
  searchNewWorkspaceProjectOptions
} from '../../source-selection/presentation/new-workspace-project-search'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'
import { groupRunTarget } from './use-new-workspace-group-target'

type ProjectOption = NewWorkspaceProjectOption<MobileWorkspaceRepo>

/** Matches projects by name or by the host they run on; a host match narrows a row to that host. */
export type NewWorkspaceProjectSearch = {
  filter: (options: readonly ProjectOption[], query: string) => ProjectOption[]
  /** The picked project's row narrowed to the picked host, as a host search lists it. */
  selectedHostRowId: string | null
}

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
  const hostLabelFor = useCallback(
    (repo: MobileWorkspaceRepo) =>
      getNewWorkspaceRunTarget(repo, t, hostPlatform, hostLabelById).label,
    [hostLabelById, hostPlatform, t]
  )
  const selectedProjectId = selectedProject?.id ?? null
  const projectSearch = useMemo<NewWorkspaceProjectSearch>(
    () => ({
      filter: (options, query) =>
        searchNewWorkspaceProjectOptions(options, repos, query, hostLabelFor),
      selectedHostRowId:
        selectedProjectId !== null && selectedRepo
          ? newWorkspaceProjectHostRowId(selectedProjectId, getRepoExecutionHostId(selectedRepo))
          : null
    }),
    [hostLabelFor, repos, selectedProjectId, selectedRepo]
  )
  const shownRunTarget = group
    ? groupRunTarget(group, t, hostPlatform, hostLabelById)
    : selectedRunTarget
  // From every checkout: the picker's list keeps one per project, maybe a remote one.
  const localRepo =
    repos.find((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID) ?? null
  return {
    projectPickerItems,
    selectedProject,
    projectSearch,
    runTargetPickerItems,
    shownRunTarget,
    localRepo
  }
}
