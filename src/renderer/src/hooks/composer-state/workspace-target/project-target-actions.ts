import { useAppStore } from '@/store/index'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { ComposerGroups } from '../composer-groups'
import { useCallback } from 'react'
import { shouldPreserveWorkspaceSourceOnRepoChange } from '../../../../../shared/new-workspace/workspace-source'
import {
  getProjectGroupIdFromNewWorkspaceOptionId,
  getProjectRowHostSetups,
  findActionableFolderProjectGroup
} from '@/lib/workspace/creation/new-workspace-project-options'
import { translate } from '@/i18n/i18n'
import { getFolderSourceRepos } from '../../../../../shared/folder-workspaces/folder-workspace-source-repos'
import { resolveWorkspaceCreationTarget } from '@/lib/workspace/creation/project-host-workspace-target'
import {
  canPinProjectHostSetup,
  sameExecutionHostId
} from '@/lib/workspace/creation/project-host-workspace-target-legacy'

export function useProjectTargetActions(
  groups: Pick<
    ComposerGroups,
    | 'composerTargetStore'
    | 'initialTargetState'
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
    | 'sparseCheckout'
    | 'targetChangeActions'
  >
) {
  const {
    actionableHostIds,
    defaultWorktreeHostId,
    eligibleRepos,
    projectGroups,
    projectChips,
    projectPicker,
    projectHostSetups,
    projects,
    repos,
    workspaceHostScope
  } = groups.composerTargetStore
  const {
    setProjectError,
    setSelectedProjectGroupId,
    setSelectedProjectHostSetupOverrideHostId,
    setSelectedProjectHostSetupOverrideId,
    userSelectedHostRef
  } = groups.initialTargetState
  const {
    isProjectGroupTarget,
    projectOptions,
    selectedWorkspaceTarget,
    setNewContainerProjectId
  } = groups.runtimeTargetSelection
  const { linkedWorkItem, setLinkedTaskSourceContext, setLinkedWorkItem, setRepoId } =
    groups.sourceContextState
  const {
    setBaseBranch,
    setBranchNameOverride,
    setBranchNameOverridePreservesNameEdits,
    setForkPushWarning,
    setLinkedGitLabIssue,
    setLinkedGitLabMR,
    setLinkedIssue,
    setLinkedPR,
    setPushTarget,
    setReuseEligibleBranch,
    setReuseSelectedBranch,
    setStartFromResetHint
  } = groups.workspaceIdentityState
  const { setCreateError, smartSourceSelectionRef } = groups.asyncComposerState
  const { reset: resetSparseCheckout } = groups.sparseCheckout
  const { handleRepoChange } = groups.targetChangeActions

  const applyProjectGroupSelection = useCallback(
    (
      group: ProjectGroup,
      sourceRepos: readonly Repo[],
      sourceGroups: readonly ProjectGroup[]
    ): void => {
      const nextSourceRepo = getFolderSourceRepos(sourceRepos, sourceGroups, group)[0]
      smartSourceSelectionRef.current = null
      setSelectedProjectGroupId(group.id)
      setNewContainerProjectId(null)
      setProjectError(null)
      setCreateError(null)
      setRepoId(nextSourceRepo?.id ?? '')
      setLinkedIssue('')
      setLinkedPR(null)
      setLinkedGitLabIssue(null)
      setLinkedGitLabMR(null)
      if (linkedWorkItem && !shouldPreserveWorkspaceSourceOnRepoChange(linkedWorkItem)) {
        setLinkedWorkItem(null)
        setLinkedTaskSourceContext(null)
      }
      resetSparseCheckout()
      setBaseBranch(undefined)
      setPushTarget(undefined)
      setBranchNameOverride(undefined)
      // Why (#5181): clear branch-scoped reuse state on a project switch too.
      setBranchNameOverridePreservesNameEdits(false)
      setReuseEligibleBranch(null)
      setReuseSelectedBranch(false)
      setForkPushWarning(null)
      setStartFromResetHint(null)
    },
    [
      linkedWorkItem,
      setNewContainerProjectId,
      setRepoId,
      setSelectedProjectGroupId,
      setProjectError,
      setCreateError,
      setLinkedIssue,
      setLinkedPR,
      setLinkedGitLabIssue,
      setLinkedGitLabMR,
      setLinkedWorkItem,
      setLinkedTaskSourceContext,
      resetSparseCheckout,
      setBaseBranch,
      setPushTarget,
      setBranchNameOverride,
      setBranchNameOverridePreservesNameEdits,
      setReuseEligibleBranch,
      setReuseSelectedBranch,
      setForkPushWarning,
      setStartFromResetHint,
      smartSourceSelectionRef
    ]
  )

  const selectAddedProjectGroup = useCallback(
    (groupId: string): boolean => {
      const state = useAppStore.getState()
      const group = findActionableFolderProjectGroup({
        projectGroups: state.projectGroups,
        groupId,
        actionableHostIds
      })
      if (!group) {
        return false
      }
      applyProjectGroupSelection(group, state.repos, state.projectGroups)
      return true
    },
    [actionableHostIds, applyProjectGroupSelection]
  )

  const handleProjectChange = useCallback(
    (projectId: string, runOnHostId?: ExecutionHostId | null): void => {
      const projectGroupId = getProjectGroupIdFromNewWorkspaceOptionId(projectId)
      if (projectGroupId) {
        const nextProjectGroup = findActionableFolderProjectGroup({
          projectGroups,
          groupId: projectGroupId,
          actionableHostIds
        })
        if (!nextProjectGroup) {
          setSelectedProjectGroupId(null)
          setProjectError(
            translate(
              'auto.hooks.useComposerState.chooseOrAddProjectBeforeWorkspace',
              'Choose or add a project before creating a workspace.'
            )
          )
          return
        }
        applyProjectGroupSelection(nextProjectGroup, repos, projectGroups)
        return
      }

      setSelectedProjectGroupId(null)
      const currentHostId =
        selectedWorkspaceTarget.status === 'ready' ? selectedWorkspaceTarget.target.hostId : null
      // Why: hosts can share a repo id, and sparse and start-from picks belong to one host.
      const needsReset = (hostId: ExecutionHostId): boolean =>
        isProjectGroupTarget || !sameExecutionHostId(hostId, currentHostId)
      // The repo id alone does not tell the host, so handleRepoChange cannot see this.
      const clearContainerOffThisHost = (hostId: ExecutionHostId): void => {
        if (hostId !== LOCAL_EXECUTION_HOST_ID) {
          setNewContainerProjectId(null)
        }
      }
      const option = projectOptions.find((candidate) => candidate.id === projectId)
      const checkout = option?.kind === 'project' ? option.checkout : undefined
      if (checkout) {
        userSelectedHostRef.current = true
        clearContainerOffThisHost(checkout.hostId)
        handleRepoChange(checkout.repoId, { forceResetStartFrom: needsReset(checkout.hostId) })
        // After handleRepoChange, which clears the override; a same-host sibling checkout needs the exact setup.
        setSelectedProjectHostSetupOverrideId(checkout.projectHostSetupId)
        setSelectedProjectHostSetupOverrideHostId(checkout.hostId)
        return
      }
      // Respect an explicit in-session Run on pick first; otherwise keep using the saved default host across projects.
      const pickedHostId = runOnHostId ?? (userSelectedHostRef.current ? currentHostId : null)
      const listed = projectChips && projectPicker.listed.some((row) => row.id === projectId)
      const nextResolution = resolveWorkspaceCreationTarget({
        ...(listed
          ? projectPicker.projectRows
          : {
              eligibleRepos,
              projectHostSetups: getProjectRowHostSetups(projectOptions, projectHostSetups)
            }),
        projects,
        projectId: option?.kind === 'project' ? option.projectId : projectId,
        preferredHostId: pickedHostId ?? defaultWorktreeHostId ?? currentHostId,
        focusedHostScope: workspaceHostScope,
        activeHostId: pickedHostId ? defaultWorktreeHostId : currentHostId,
        actionableHostIds
      })
      if (nextResolution.status !== 'ready') {
        return
      }
      if (runOnHostId === nextResolution.target.hostId) {
        userSelectedHostRef.current = true
      }
      clearContainerOffThisHost(nextResolution.target.hostId)
      handleRepoChange(nextResolution.target.repoId, {
        forceResetStartFrom: needsReset(nextResolution.target.hostId)
      })
      if (
        canPinProjectHostSetup(
          projectHostSetups,
          nextResolution.target.projectHostSetupId,
          nextResolution.target.hostId
        )
      ) {
        setSelectedProjectHostSetupOverrideId(nextResolution.target.projectHostSetupId)
        setSelectedProjectHostSetupOverrideHostId(nextResolution.target.hostId)
      }
    },
    [
      applyProjectGroupSelection,
      defaultWorktreeHostId,
      eligibleRepos,
      actionableHostIds,
      handleRepoChange,
      isProjectGroupTarget,
      projectGroups,
      projectChips,
      projectPicker,
      projectHostSetups,
      projectOptions,
      projects,
      repos,
      selectedWorkspaceTarget,
      setNewContainerProjectId,
      userSelectedHostRef,
      workspaceHostScope,
      setSelectedProjectGroupId,
      setSelectedProjectHostSetupOverrideHostId,
      setSelectedProjectHostSetupOverrideId,
      setProjectError
    ]
  )

  return {
    handleProjectChange,
    selectAddedProjectGroup
  }
}
