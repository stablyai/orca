import {
  folderProjectGroupTarget,
  findActionableFolderProjectGroup
} from '@/lib/workspace/creation/folder-project-group-target'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { ComposerModel } from '../composer-model'

type ProjectTargetActionsInput = Pick<
  ComposerModel,
  | 'actionableHostIds'
  | 'defaultWorktreeHostId'
  | 'eligibleRepos'
  | 'handleRepoChange'
  | 'initialProjectGroupAppliedRef'
  | 'isProjectGroupTarget'
  | 'linkedWorkItem'
  | 'projectGroups'
  | 'projectHostSetups'
  | 'projectOptions'
  | 'projects'
  | 'repos'
  | 'setBaseBranch'
  | 'setBranchNameOverride'
  | 'setBranchNameOverridePreservesNameEdits'
  | 'setForkPushWarning'
  | 'setLinkedGitLabIssue'
  | 'setLinkedGitLabMR'
  | 'setLinkedIssue'
  | 'setLinkedPR'
  | 'setLinkedTaskSourceContext'
  | 'setLinkedWorkItem'
  | 'setProjectError'
  | 'setPushTarget'
  | 'setRepoId'
  | 'setReuseEligibleBranch'
  | 'setReuseSelectedBranch'
  | 'setSelectedGroupTarget'
  | 'setSelectedProjectHostSetupOverrideHostId'
  | 'setSelectedProjectHostSetupOverrideId'
  | 'setSparseDirectories'
  | 'setSparseEnabled'
  | 'setSparseSelectedPresetId'
  | 'setStartFromResetHint'
  | 'smartSourceSelectionRef'
  | 'selectedWorkspaceTarget'
  | 'userSelectedHostRef'
  | 'workspaceHostScope'
>

import { useCallback } from 'react'
import { shouldPreserveWorkspaceSourceOnRepoChange } from '../../../../../shared/new-workspace/workspace-source'
import {
  NEW_WORKSPACE_PROJECT_GROUP_OPTION_PREFIX,
  getProjectRowHostSetups
} from '@/lib/workspace/creation/new-workspace-project-options'
import { translate } from '@/i18n/i18n'
import '@/components/sidebar/workspace-creation/folder/folder-workspace-source-repos'
import { getFolderSourceRepos } from '../../../../../shared/folder-workspaces/folder-workspace-source-repos'
import { resolveWorkspaceCreationTarget } from '@/lib/workspace/creation/project-host-workspace-target'
import { canPinProjectHostSetup } from '@/lib/workspace/creation/project-host-workspace-target-legacy'

export function useProjectTargetActions(input: ProjectTargetActionsInput) {
  const {
    actionableHostIds,
    defaultWorktreeHostId,
    eligibleRepos,
    handleRepoChange,
    initialProjectGroupAppliedRef,
    isProjectGroupTarget,
    linkedWorkItem,
    projectGroups,
    projectHostSetups,
    projectOptions,
    projects,
    repos,
    setBaseBranch,
    setBranchNameOverride,
    setBranchNameOverridePreservesNameEdits,
    setForkPushWarning,
    setLinkedGitLabIssue,
    setLinkedGitLabMR,
    setLinkedIssue,
    setLinkedPR,
    setLinkedTaskSourceContext,
    setLinkedWorkItem,
    setProjectError,
    setPushTarget,
    setRepoId,
    setReuseEligibleBranch,
    setReuseSelectedBranch,
    setSelectedGroupTarget,
    setSelectedProjectHostSetupOverrideHostId,
    setSelectedProjectHostSetupOverrideId,
    setSparseDirectories,
    setSparseEnabled,
    setSparseSelectedPresetId,
    setStartFromResetHint,
    smartSourceSelectionRef,
    selectedWorkspaceTarget,
    userSelectedHostRef,
    workspaceHostScope
  } = input

  const applyProjectGroupSelection = useCallback(
    (
      group: ProjectGroup,
      sourceRepos: readonly Repo[],
      sourceGroups: readonly ProjectGroup[]
    ): void => {
      const nextSourceRepo = getFolderSourceRepos(sourceRepos, sourceGroups, group)[0]
      smartSourceSelectionRef.current = null
      setSelectedGroupTarget(folderProjectGroupTarget(group))
      setProjectError(null)
      setRepoId(nextSourceRepo?.id ?? '')
      setLinkedIssue('')
      setLinkedPR(null)
      setLinkedGitLabIssue(null)
      setLinkedGitLabMR(null)
      if (linkedWorkItem && !shouldPreserveWorkspaceSourceOnRepoChange(linkedWorkItem)) {
        setLinkedWorkItem(null)
        setLinkedTaskSourceContext(null)
      }
      setSparseEnabled(false)
      setSparseDirectories('')
      setSparseSelectedPresetId(null)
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
      setRepoId,
      setSelectedGroupTarget,
      setProjectError,
      setLinkedIssue,
      setLinkedPR,
      setLinkedGitLabIssue,
      setLinkedGitLabMR,
      setLinkedWorkItem,
      setLinkedTaskSourceContext,
      setSparseEnabled,
      setSparseDirectories,
      setSparseSelectedPresetId,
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
    (groupId: string, hostId?: ExecutionHostId): boolean => {
      const state = useAppStore.getState()
      const group = findActionableFolderProjectGroup({
        projectGroups: state.projectGroups,
        groupId,
        hostId,
        actionableHostIds
      })
      if (!group) {
        return false
      }
      initialProjectGroupAppliedRef.current = true
      applyProjectGroupSelection(group, state.repos, state.projectGroups)
      return true
    },
    [actionableHostIds, initialProjectGroupAppliedRef, applyProjectGroupSelection]
  )

  const handleProjectChange = useCallback(
    (projectId: string): void => {
      initialProjectGroupAppliedRef.current = true
      const option = projectOptions.find((candidate) => candidate.id === projectId)
      if (projectId.startsWith(NEW_WORKSPACE_PROJECT_GROUP_OPTION_PREFIX)) {
        const nextProjectGroup =
          option?.kind === 'project-group' &&
          findActionableFolderProjectGroup({
            projectGroups,
            groupId: option.projectGroupId,
            hostId: option.hostId,
            actionableHostIds
          })
        if (!nextProjectGroup) {
          setSelectedGroupTarget(null)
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

      setSelectedGroupTarget(null)
      const checkout = option?.kind === 'project' ? option.checkout : undefined
      if (checkout) {
        userSelectedHostRef.current = true
        handleRepoChange(checkout.repoId, { forceResetStartFrom: isProjectGroupTarget })
        // After handleRepoChange, which clears the override; a same-host sibling checkout needs the exact setup.
        setSelectedProjectHostSetupOverrideId(checkout.projectHostSetupId)
        setSelectedProjectHostSetupOverrideHostId(checkout.hostId)
        return
      }
      const currentHostId =
        selectedWorkspaceTarget.status === 'ready' ? selectedWorkspaceTarget.target.hostId : null
      // Respect an explicit in-session Run on pick first; otherwise keep using the saved default host across projects.
      const preferredHostId = userSelectedHostRef.current
        ? (currentHostId ?? defaultWorktreeHostId)
        : (defaultWorktreeHostId ?? currentHostId)
      const fallbackHostId = userSelectedHostRef.current ? defaultWorktreeHostId : currentHostId
      const nextResolution = resolveWorkspaceCreationTarget({
        eligibleRepos,
        projects,
        projectHostSetups: getProjectRowHostSetups(projectOptions, projectHostSetups),
        projectId: option?.kind === 'project' ? option.projectId : projectId,
        preferredHostId,
        focusedHostScope: workspaceHostScope,
        activeHostId: fallbackHostId,
        actionableHostIds
      })
      if (nextResolution.status !== 'ready') {
        return
      }
      handleRepoChange(nextResolution.target.repoId, { forceResetStartFrom: isProjectGroupTarget })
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
      projectHostSetups,
      projectOptions,
      projects,
      repos,
      selectedWorkspaceTarget,
      userSelectedHostRef,
      workspaceHostScope,
      initialProjectGroupAppliedRef,
      setSelectedGroupTarget,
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
