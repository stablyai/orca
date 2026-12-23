import { useEffect } from 'react'
import { canPinProjectHostSetup } from '@/lib/workspace/creation/project-host-workspace-target-legacy'
import type { ComposerModel } from '../composer-model'
import { pickerRepos } from '../../../../../shared/project/catalog/hidden-projects'

export type DraftTargetSyncInput = Pick<
  ComposerModel,
  | 'agentPrompt'
  | 'attachmentPaths'
  | 'baseBranch'
  | 'baseBranchNamesWorkspace'
  | 'compareBaseRef'
  | 'eligibleRepos'
  | 'fetchSparsePresets'
  | 'folderSourceRepos'
  | 'linkedGitLabIssue'
  | 'linkedGitLabMR'
  | 'linkedIssue'
  | 'linkedPR'
  | 'linkedWorkItem'
  | 'name'
  | 'note'
  | 'persistDraft'
  | 'pendingInitialWorkspaceTarget'
  | 'projectHostSetups'
  | 'repoId'
  | 'selectedGroupTarget'
  | 'selectedRepo'
  | 'selectedRepoIsGit'
  | 'selectedWorkspaceTarget'
  | 'setNewWorkspaceDraft'
  | 'setRepoId'
  | 'setSelectedProjectHostSetupOverrideHostId'
  | 'setSelectedProjectHostSetupOverrideId'
  | 'sparsePresetsByRepo'
  | 'taskSourceContext'
  | 'tuiAgent'
>

export function useDraftTargetSync(state: DraftTargetSyncInput): void {
  const {
    agentPrompt,
    attachmentPaths,
    baseBranch,
    baseBranchNamesWorkspace,
    compareBaseRef,
    eligibleRepos,
    fetchSparsePresets,
    folderSourceRepos,
    linkedGitLabIssue,
    linkedGitLabMR,
    linkedIssue,
    linkedPR,
    linkedWorkItem,
    name,
    note,
    persistDraft,
    pendingInitialWorkspaceTarget,
    projectHostSetups,
    repoId,
    selectedGroupTarget,
    selectedRepo,
    selectedRepoIsGit,
    selectedWorkspaceTarget,
    setNewWorkspaceDraft,
    setRepoId,
    setSelectedProjectHostSetupOverrideHostId,
    setSelectedProjectHostSetupOverrideId,
    sparsePresetsByRepo,
    taskSourceContext,
    tuiAgent
  } = state

  useEffect(() => {
    if (!persistDraft) {
      return
    }
    setNewWorkspaceDraft({
      repoId: repoId || null,
      projectId:
        selectedGroupTarget !== null
          ? null
          : selectedWorkspaceTarget.status === 'ready'
            ? selectedWorkspaceTarget.target.projectId
            : null,
      projectGroupId: selectedGroupTarget?.projectGroupId ?? null,
      hostId:
        selectedGroupTarget !== null
          ? selectedGroupTarget.hostId
          : selectedWorkspaceTarget.status === 'ready'
            ? selectedWorkspaceTarget.target.hostId
            : null,
      projectHostSetupId:
        selectedGroupTarget !== null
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
    selectedGroupTarget,
    selectedWorkspaceTarget,
    setNewWorkspaceDraft,
    taskSourceContext,
    tuiAgent
  ])

  useEffect(() => {
    if (selectedGroupTarget || pendingInitialWorkspaceTarget || repoId) {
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
    selectedGroupTarget,
    pendingInitialWorkspaceTarget,
    projectHostSetups,
    repoId,
    selectedWorkspaceTarget,
    setRepoId,
    setSelectedProjectHostSetupOverrideHostId,
    setSelectedProjectHostSetupOverrideId
  ])

  useEffect(() => {
    if (!selectedGroupTarget) {
      return
    }
    if (repoId && folderSourceRepos.some((repo) => repo.id === repoId)) {
      return
    }
    setRepoId(folderSourceRepos[0]?.id ?? '')
  }, [folderSourceRepos, repoId, selectedGroupTarget, setRepoId])

  // Load presets before sparse mode: its Advanced dropdown is always visible.
  useEffect(() => {
    if (!repoId || !selectedRepoIsGit || selectedRepo?.connectionId) {
      return
    }
    if (sparsePresetsByRepo[repoId] !== undefined) {
      return
    }
    void fetchSparsePresets(repoId)
  }, [
    fetchSparsePresets,
    repoId,
    selectedRepo?.connectionId,
    selectedRepoIsGit,
    sparsePresetsByRepo
  ])
}
