import { useCallback } from 'react'
import { appStoreActions } from '@/store/actions'
import { refreshHostedReviewCard } from '@/store/slices/hosted-review/hosted-review-card-refresh'
import { resolveCreatedHostedReviewLink } from '../../source-control/review/source-control-created-review-link'
import { forgetCreateReviewDraft } from '../../source-control/panel/worktree-operation-store'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { HostedReviewProvider } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { createdReviewIsForeground } from '../../hosted-review/creation/created-review-foreground'
import { matchesCreatedGitLabReview } from '../refresh/checks-panel-git-status-snapshot'
import type { ChecksPanelGroups } from '../panel/panel-groups'

export function useChecksPanelCreatedReview({
  workspace,
  panel,
  review,
  eligibility,
  polling,
  reviewActions
}: Pick<
  ChecksPanelGroups,
  'workspace' | 'panel' | 'review' | 'eligibility' | 'polling' | 'reviewActions'
>) {
  const { activeWorktree, activeWorktreeId, branch, operationStore, repo } = workspace
  const { confirmedFork } = eligibility
  const {
    fetchHostedReviewForBranch,
    setRightSidebarOpen,
    setRightSidebarTab,
    updateWorktreeMeta
  } = appStoreActions
  const {
    fallbackGitHubPRNumber,
    linkedAzureDevOpsPR,
    linkedBitbucketPR,
    linkedGiteaPR,
    linkedGitLabMR,
    linkedPR
  } = review
  const { fetchGitLabDetails } = polling
  const { refreshLinkedGitHubPullRequest } = reviewActions
  // Read outside the callback so its deps name exactly what it uses.
  const currentHeadOid = activeWorktree?.head ?? null
  const activeWorktreeHostId = activeWorktree?.hostId
  return useCallback(
    async (
      result: {
        provider: HostedReviewProvider
        number: number
        url: string
        head?: string
      },
      // Late creation still links its worktree but must not update a panel that switched context.
      panelShowsReview: boolean
    ): Promise<void> => {
      if (!repo || !branch) {
        return
      }
      forgetCreateReviewDraft(operationStore, branch)
      if (createdReviewIsForeground(activeWorktreeId, panelShowsReview)) {
        setRightSidebarOpen(true)
        setRightSidebarTab('checks')
      }
      try {
        const createdLink = resolveCreatedHostedReviewLink(result, confirmedFork, branch)
        if (activeWorktreeId && result.provider !== 'unsupported') {
          await updateWorktreeMeta(activeWorktreeId, createdLink.worktree, {
            executionHostId: activeWorktreeHostId
          })
        }
        const linkedReviewNumbers = {
          linkedGitHubPR: linkedPR,
          fallbackGitHubPR: fallbackGitHubPRNumber,
          linkedGitLabMR,
          linkedBitbucketPR,
          linkedAzureDevOpsPR,
          linkedGiteaPR,
          ...createdLink.lookup
        }
        if (result.provider === 'gitlab') {
          const refreshedReview = await refreshHostedReviewCard(fetchHostedReviewForBranch, {
            repoPath: repo.path,
            repoId: repo.id,
            repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
            branch,
            currentHeadOid,
            ...linkedReviewNumbers
          })
          if (!panelShowsReview) {
            return
          }
          const refreshedGitLabReview =
            refreshedReview?.provider === 'gitlab' ? refreshedReview : null
          await fetchGitLabDetails({
            mrNumberOverride: result.number,
            headShaOverride: refreshedGitLabReview?.headSha,
            projectRefOverride: refreshedGitLabReview?.gitlabProject,
            commitAsCurrent: true,
            isRequestCurrent: () =>
              panel.mountedRef.current &&
              matchesCreatedGitLabReview(
                panel.panelContextKey,
                panel.panelContextKeyRef.current,
                result.number
              )
          })
          return
        }
        if (result.provider !== 'github') {
          await refreshHostedReviewCard(fetchHostedReviewForBranch, {
            repoPath: repo.path,
            repoId: repo.id,
            repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
            branch,
            currentHeadOid,
            ...linkedReviewNumbers
          })
          return
        }
        await refreshLinkedGitHubPullRequest(result.number)
      } catch {
        // The success toast keeps the hosted URL available; Checks can be refreshed manually.
      }
    },
    [
      currentHeadOid,
      activeWorktreeHostId,
      activeWorktreeId,
      branch,
      fallbackGitHubPRNumber,
      fetchGitLabDetails,
      fetchHostedReviewForBranch,
      confirmedFork,
      linkedAzureDevOpsPR,
      linkedBitbucketPR,
      linkedGiteaPR,
      linkedGitLabMR,
      linkedPR,
      operationStore,
      panel,
      refreshLinkedGitHubPullRequest,
      repo,
      setRightSidebarOpen,
      setRightSidebarTab,
      updateWorktreeMeta
    ]
  )
}
