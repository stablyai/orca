import { useEffect } from 'react'
import { canPinProjectHostSetup } from '@/lib/workspace/creation/project-host-workspace-target-legacy'
import type { ComposerGroups } from '../composer-groups'
import { pickerRepos } from '../../../../../shared/project/catalog/hidden-projects'

export function useRepoSelectionDefaults(
  groups: Pick<
    ComposerGroups,
    'composerTargetStore' | 'initialTargetState' | 'runtimeTargetSelection' | 'sourceContextState'
  >
): void {
  const { eligibleRepos, projectHostSetups } = groups.composerTargetStore
  const {
    pendingInitialWorkspaceTarget,
    skipDefaultRepo,
    selectedProjectGroup,
    setSelectedProjectHostSetupOverrideHostId,
    setSelectedProjectHostSetupOverrideId
  } = groups.initialTargetState
  const { folderSourceRepos, isProjectGroupTarget, repoId, selectedWorkspaceTarget } =
    groups.runtimeTargetSelection
  const { setRepoId } = groups.sourceContextState
  useEffect(() => {
    if (isProjectGroupTarget || skipDefaultRepo || pendingInitialWorkspaceTarget || repoId) {
      return
    }
    // Prefer the resolved default target (when listed) over the raw first listed repo; pin its setup to avoid duplicate-repo-id drift.
    const listed = pickerRepos(eligibleRepos)
    if (
      selectedWorkspaceTarget.status === 'ready' &&
      listed.some((repo) => repo.id === selectedWorkspaceTarget.target.repoId)
    ) {
      if (
        canPinProjectHostSetup(
          projectHostSetups,
          selectedWorkspaceTarget.target.projectHostSetupId,
          selectedWorkspaceTarget.target.hostId
        )
      ) {
        setSelectedProjectHostSetupOverrideId(selectedWorkspaceTarget.target.projectHostSetupId)
        setSelectedProjectHostSetupOverrideHostId(selectedWorkspaceTarget.target.hostId)
      }
      setRepoId(selectedWorkspaceTarget.target.repoId)
      return
    }
    const firstListed = listed[0]
    if (firstListed?.id) {
      setRepoId(firstListed.id)
    }
  }, [
    eligibleRepos,
    isProjectGroupTarget,
    pendingInitialWorkspaceTarget,
    skipDefaultRepo,
    projectHostSetups,
    repoId,
    selectedWorkspaceTarget,
    setRepoId,
    setSelectedProjectHostSetupOverrideHostId,
    setSelectedProjectHostSetupOverrideId
  ])

  useEffect(() => {
    if (!selectedProjectGroup) {
      return
    }
    if (repoId && folderSourceRepos.some((repo) => repo.id === repoId)) {
      return
    }
    setRepoId(folderSourceRepos[0]?.id ?? '')
  }, [folderSourceRepos, repoId, selectedProjectGroup, setRepoId])
}
