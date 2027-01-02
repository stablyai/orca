import { basename, getRelativePathInsideRoot } from '@/lib/path'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import type { AppState } from '@/store/types'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { useSourceControlScope } from '../panel/worktree-scope'
import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { sourceControlRouting } from './source-control-file-open-actions'

const commands = {
  allocateCommitMessageGenerationRequestId: (
    ...args: Parameters<AppState['allocateCommitMessageGenerationRequestId']>
  ) => useAppStore.getState().allocateCommitMessageGenerationRequestId(...args),
  allocatePullRequestGenerationRequestId: (
    ...args: Parameters<AppState['allocatePullRequestGenerationRequestId']>
  ) => useAppStore.getState().allocatePullRequestGenerationRequestId(...args),
  beginGitBranchCompareRequest: (...args: Parameters<AppState['beginGitBranchCompareRequest']>) =>
    useAppStore.getState().beginGitBranchCompareRequest(...args),
  deleteDiffComment: (...args: Parameters<AppState['deleteDiffComment']>) =>
    useAppStore.getState().deleteDiffComment(...args),
  deleteDiffCommentsByIds: (...args: Parameters<AppState['deleteDiffCommentsByIds']>) =>
    useAppStore.getState().deleteDiffCommentsByIds(...args),
  enqueueGitHubPRRefresh: (...args: Parameters<AppState['enqueueGitHubPRRefresh']>) =>
    useAppStore.getState().enqueueGitHubPRRefresh(...args),
  ensureHostedReviewPushTarget: (...args: Parameters<AppState['ensureHostedReviewPushTarget']>) =>
    useAppStore.getState().ensureHostedReviewPushTarget(...args),
  fastForwardBranch: (...args: Parameters<AppState['fastForwardBranch']>) =>
    useAppStore.getState().fastForwardBranch(...args),
  fetchBranch: (...args: Parameters<AppState['fetchBranch']>) =>
    useAppStore.getState().fetchBranch(...args),
  fetchUpstreamStatus: (...args: Parameters<AppState['fetchUpstreamStatus']>) =>
    useAppStore.getState().fetchUpstreamStatus(...args),
  openModal: (...args: Parameters<AppState['openModal']>) =>
    useAppStore.getState().openModal(...args),
  openSettingsPage: (...args: Parameters<AppState['openSettingsPage']>) =>
    useAppStore.getState().openSettingsPage(...args),
  openSettingsTarget: (...args: Parameters<AppState['openSettingsTarget']>) =>
    useAppStore.getState().openSettingsTarget(...args),
  pullBranch: (...args: Parameters<AppState['pullBranch']>) =>
    useAppStore.getState().pullBranch(...args),
  pushBranch: (...args: Parameters<AppState['pushBranch']>) =>
    useAppStore.getState().pushBranch(...args),
  rebaseFromBase: (...args: Parameters<AppState['rebaseFromBase']>) =>
    useAppStore.getState().rebaseFromBase(...args),
  setCommitMessageGenerationRecord: (
    ...args: Parameters<AppState['setCommitMessageGenerationRecord']>
  ) => useAppStore.getState().setCommitMessageGenerationRecord(...args),
  setGitBranchCompareResult: (...args: Parameters<AppState['setGitBranchCompareResult']>) =>
    useAppStore.getState().setGitBranchCompareResult(...args),
  setGitStatus: (...args: Parameters<AppState['setGitStatus']>) =>
    useAppStore.getState().setGitStatus(...args),
  setPullRequestGenerationRecord: (
    ...args: Parameters<AppState['setPullRequestGenerationRecord']>
  ) => useAppStore.getState().setPullRequestGenerationRecord(...args),
  setRightSidebarOpen: (...args: Parameters<AppState['setRightSidebarOpen']>) =>
    useAppStore.getState().setRightSidebarOpen(...args),
  setRightSidebarTab: (...args: Parameters<AppState['setRightSidebarTab']>) =>
    useAppStore.getState().setRightSidebarTab(...args),
  setUpstreamStatus: (...args: Parameters<AppState['setUpstreamStatus']>) =>
    useAppStore.getState().setUpstreamStatus(...args),
  syncBranch: (...args: Parameters<AppState['syncBranch']>) =>
    useAppStore.getState().syncBranch(...args),
  updateCommitMessageGenerationRecord: (
    ...args: Parameters<AppState['updateCommitMessageGenerationRecord']>
  ) => useAppStore.getState().updateCommitMessageGenerationRecord(...args),
  updatePullRequestGenerationRecord: (
    ...args: Parameters<AppState['updatePullRequestGenerationRecord']>
  ) => useAppStore.getState().updatePullRequestGenerationRecord(...args),
  updateSettings: (...args: Parameters<AppState['updateSettings']>) =>
    useAppStore.getState().updateSettings(...args),
  updateWorktreeGitIdentity: (...args: Parameters<AppState['updateWorktreeGitIdentity']>) =>
    useAppStore.getState().updateWorktreeGitIdentity(...args)
}

/** Read fixed-identity actions via getState; key section wrappers on primitive routing so store writes never rebuild them. */
export function useSourceControlStoreActions(
  activeRepo: Repo | null,
  activeWorktree: Pick<Worktree, 'hostId'> | null
) {
  const { executionHostId, placementWorkspaceId, runtimeEnvironmentId } =
    sourceControlRouting(useSourceControlScope())
  // The store matches rows by their own host; the selected host can be the paired server of an SSH row.
  const selectedHostId = useAppStoreKey('activeWorkspaceExecutionHostId')
  const worktreeHostId = executionHostId ?? activeWorktree?.hostId ?? selectedHostId ?? undefined
  // A paired server owns the repo of an SSH worktree, so the worktree's host would not find it.
  const repoHostId = activeRepo ? getRepoExecutionHostId(activeRepo) : undefined

  return useMemo(() => {
    const options = { placementWorkspaceId, executionHostId, runtimeEnvironmentId }
    const createHostedReview: AppState['createHostedReview'] = (path, input) =>
      useAppStore.getState().createHostedReview(path, {
        ...input,
        ...(repoHostId ? { repoOwnerExecutionHostId: repoHostId } : {})
      })
    const createStackedHostedReview: AppState['createStackedHostedReview'] = (path, input) =>
      useAppStore.getState().createStackedHostedReview(path, {
        ...input,
        ...(repoHostId ? { repoOwnerExecutionHostId: repoHostId } : {})
      })
    const fetchHostedReviewForBranch: AppState['fetchHostedReviewForBranch'] = (
      path,
      branch,
      options
    ) =>
      useAppStore.getState().fetchHostedReviewForBranch(path, branch, {
        ...options,
        ...(repoHostId ? { repoOwnerExecutionHostId: repoHostId } : {})
      })
    const fetchPRForBranch: AppState['fetchPRForBranch'] = (path, branch, options) =>
      useAppStore.getState().fetchPRForBranch(path, branch, {
        ...options,
        ...(repoHostId ? { repoOwnerExecutionHostId: repoHostId } : {})
      })
    const getHostedReviewCreationEligibility: AppState['getHostedReviewCreationEligibility'] = (
      args
    ) =>
      useAppStore.getState().getHostedReviewCreationEligibility({
        ...args,
        ...(repoHostId ? { repoOwnerExecutionHostId: repoHostId } : {})
      })
    const openAllDiffs: AppState['openAllDiffs'] = (id, path, alternate, filter, entries, extra) =>
      useAppStore
        .getState()
        .openAllDiffs(id, path, alternate, filter, entries, { ...options, ...extra })
    const openBranchAllDiffs: AppState['openBranchAllDiffs'] = (id, path, compare, alternate) =>
      useAppStore.getState().openBranchAllDiffs(id, path, compare, alternate, options)
    const openConflictReview: AppState['openConflictReview'] = (id, path, entries, source) =>
      useAppStore.getState().openConflictReview(id, path, entries, source, options)
    const updateRepo: AppState['updateRepo'] = (id, updates, options) =>
      useAppStore.getState().updateRepo(id, updates, {
        ...options,
        ...(repoHostId ? { hostId: repoHostId } : {})
      })
    const updateWorktreeMeta: AppState['updateWorktreeMeta'] = (id, updates, options) =>
      useAppStore.getState().updateWorktreeMeta(id, updates, {
        ...options,
        ...(worktreeHostId ? { executionHostId: worktreeHostId } : {})
      })
    const revealInExplorer: AppState['revealInExplorer'] = (id, path) => {
      if (!placementWorkspaceId) {
        useAppStore.getState().revealInExplorer(id, path)
        return
      }
      const latest = useAppStore.getState()
      const groupId = latest.activeGroupIdByWorktree[placementWorkspaceId]
      const root = latest.getKnownWorktreeById(id, executionHostId)?.path ?? null
      useAppStore.getState().openFile(
        {
          filePath: path,
          relativePath: getRelativePathInsideRoot(path, root) ?? basename(path),
          worktreeId: id,
          language: detectLanguage(path),
          mode: 'edit',
          runtimeEnvironmentId
        },
        {
          ...options,
          targetGroupId: groupId,
          preview: false
        }
      )
    }
    return {
      allocateCommitMessageGenerationRequestId: commands.allocateCommitMessageGenerationRequestId,
      allocatePullRequestGenerationRequestId: commands.allocatePullRequestGenerationRequestId,
      beginGitBranchCompareRequest: commands.beginGitBranchCompareRequest,
      createHostedReview,
      createStackedHostedReview,
      deleteDiffComment: commands.deleteDiffComment,
      deleteDiffCommentsByIds: commands.deleteDiffCommentsByIds,
      enqueueGitHubPRRefresh: commands.enqueueGitHubPRRefresh,
      ensureHostedReviewPushTarget: commands.ensureHostedReviewPushTarget,
      fastForwardBranch: commands.fastForwardBranch,
      fetchBranch: commands.fetchBranch,
      fetchHostedReviewForBranch,
      fetchPRForBranch,
      fetchUpstreamStatus: commands.fetchUpstreamStatus,
      getHostedReviewCreationEligibility,
      openAllDiffs,
      openBranchAllDiffs,
      openConflictReview,
      openModal: commands.openModal,
      openSettingsPage: commands.openSettingsPage,
      openSettingsTarget: commands.openSettingsTarget,
      pullBranch: commands.pullBranch,
      pushBranch: commands.pushBranch,
      rebaseFromBase: commands.rebaseFromBase,
      revealInExplorer,
      setCommitMessageGenerationRecord: commands.setCommitMessageGenerationRecord,
      setGitBranchCompareResult: commands.setGitBranchCompareResult,
      setGitStatus: commands.setGitStatus,
      setPullRequestGenerationRecord: commands.setPullRequestGenerationRecord,
      setRightSidebarOpen: commands.setRightSidebarOpen,
      setRightSidebarTab: commands.setRightSidebarTab,
      setUpstreamStatus: commands.setUpstreamStatus,
      syncBranch: commands.syncBranch,
      updateCommitMessageGenerationRecord: commands.updateCommitMessageGenerationRecord,
      updatePullRequestGenerationRecord: commands.updatePullRequestGenerationRecord,
      updateRepo,
      updateSettings: commands.updateSettings,
      updateWorktreeGitIdentity: commands.updateWorktreeGitIdentity,
      updateWorktreeMeta
    }
  }, [executionHostId, placementWorkspaceId, repoHostId, runtimeEnvironmentId, worktreeHostId])
}

export type SourceControlStoreActions = ReturnType<typeof useSourceControlStoreActions>
