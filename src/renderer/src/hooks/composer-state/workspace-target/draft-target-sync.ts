import { useEffect } from 'react'
import { canPinProjectHostSetup } from '@/lib/workspace/creation/project-host-workspace-target-legacy'
import type { ComposerGroups } from '../composer-groups'
import { sparsePresetCacheKey } from '@/store/slices/worktrees/create/sparse-presets'
import { pickerRepos } from '../../../../../shared/project/catalog/hidden-projects'

export function useDraftTargetSync(
  groups: Pick<
    ComposerGroups,
    | 'composerTargetStore'
    | 'initialTargetState'
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
  >
): void {
  const {
    eligibleRepos,
    fetchSparsePresets,
    persistDraft,
    projectHostSetups,
    setNewWorkspaceDraft,
    sparsePresetsByRepo
  } = groups.composerTargetStore
  const {
    pendingInitialWorkspaceTarget,
    selectedProjectGroup,
    setSelectedProjectHostSetupOverrideHostId,
    setSelectedProjectHostSetupOverrideId
  } = groups.initialTargetState
  const {
    folderSourceRepos,
    isProjectGroupTarget,
    repoId,
    selectedRepo,
    selectedRepoExecutionHostId,
    selectedRepoIsGit,
    selectedWorkspaceTarget
  } = groups.runtimeTargetSelection
  const { agentPrompt, attachmentPaths, linkedWorkItem, name, note, setRepoId, taskSourceContext } =
    groups.sourceContextState
  const {
    baseBranch,
    baseBranchNamesWorkspace,
    compareBaseRef,
    linkedGitLabIssue,
    linkedGitLabMR,
    linkedIssue,
    linkedPR,
    tuiAgent
  } = groups.workspaceIdentityState

  useEffect(() => {
    if (!persistDraft) {
      return
    }
    setNewWorkspaceDraft({
      repoId: repoId || null,
      projectId:
        selectedProjectGroup !== null
          ? null
          : selectedWorkspaceTarget.status === 'ready'
            ? selectedWorkspaceTarget.target.projectId
            : null,
      projectGroupId: selectedProjectGroup?.id ?? null,
      hostId:
        selectedProjectGroup !== null
          ? null
          : selectedWorkspaceTarget.status === 'ready'
            ? selectedWorkspaceTarget.target.hostId
            : null,
      projectHostSetupId:
        selectedProjectGroup !== null
          ? null
          : selectedWorkspaceTarget.status === 'ready'
            ? selectedWorkspaceTarget.target.projectHostSetupId
            : null,
      name,
      prompt: agentPrompt,
      note,
      attachments: attachmentPaths,
      linkedWorkItem,
      linkedTaskSourceContext: taskSourceContext,
      agent: tuiAgent,
      linkedIssue,
      linkedPR,
      linkedGitLabIssue,
      linkedGitLabMR,
      ...(baseBranch !== undefined ? { baseBranch, baseBranchNamesWorkspace } : {}),
      ...(compareBaseRef !== undefined ? { compareBaseRef } : {})
    })
  }, [
    persistDraft,
    agentPrompt,
    attachmentPaths,
    baseBranch,
    baseBranchNamesWorkspace,
    compareBaseRef,
    linkedIssue,
    linkedPR,
    linkedGitLabIssue,
    linkedGitLabMR,
    linkedWorkItem,
    note,
    name,
    repoId,
    selectedProjectGroup,
    selectedWorkspaceTarget,
    setNewWorkspaceDraft,
    taskSourceContext,
    tuiAgent
  ])

  useEffect(() => {
    if (isProjectGroupTarget || pendingInitialWorkspaceTarget || repoId) {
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

  // Load presets before sparse mode: its Advanced dropdown is always visible.
  useEffect(() => {
    if (!repoId || !selectedRepoIsGit || selectedRepo?.connectionId) {
      return
    }
    if (
      !selectedRepoExecutionHostId ||
      sparsePresetsByRepo[sparsePresetCacheKey(repoId, selectedRepoExecutionHostId)] !== undefined
    ) {
      return
    }
    void fetchSparsePresets(repoId, selectedRepoExecutionHostId)
  }, [
    fetchSparsePresets,
    repoId,
    selectedRepo?.connectionId,
    selectedRepoExecutionHostId,
    selectedRepoIsGit,
    sparsePresetsByRepo
  ])
}
