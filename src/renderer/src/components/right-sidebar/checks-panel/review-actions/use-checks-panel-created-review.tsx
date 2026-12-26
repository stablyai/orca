import { useCallback } from 'react'
import { appStoreActions } from '@/store/actions'
import { refreshHostedReviewCard } from '@/store/slices/hosted-review/hosted-review-card-refresh'
import { resolveCreatedHostedReviewLink } from '../../source-control/review/source-control-created-review-link'
import { forgetCreateReviewDraft } from '../../source-control/panel/worktree-operation-store'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { HostedReviewProvider } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { createdReviewIsForeground } from '../../hosted-review/creation/created-review-foreground'
import type { ChecksPanelGroups } from '../panel/panel-groups'

type CreatedReviewRefreshReviewNumbers = Pick<
  Parameters<typeof refreshHostedReviewCard>[1],
  | 'linkedGitHubPR'
  | 'fallbackGitHubPR'
  | 'linkedGitLabMR'
  | 'linkedBitbucketPR'
  | 'linkedAzureDevOpsPR'
  | 'linkedGiteaPR'
>

export function checksPanelCreatedReviewRefreshArgs(
  repo: Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>,
  branch: string,
  currentHeadOid: string | null,
  linkedReviewNumbers: CreatedReviewRefreshReviewNumbers
): Parameters<typeof refreshHostedReviewCard>[1] {
  return {
    repoPath: repo.path,
    repoId: repo.id,
    repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
    branch,
    currentHeadOid,
    ...linkedReviewNumbers
  }
}

export function useChecksPanelCreatedReview({
  workspace,
  review,
  polling,
  reviewActions
}: Pick<ChecksPanelGroups, 'workspace' | 'review' | 'polling' | 'reviewActions'>) {
  const { activeWorktree, activeWorktreeId, branch, operationStore, repo } = workspace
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
  return useCallback(
    async (
      result: {
        provider: HostedReviewProvider
        number: number
        url: string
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
        const createdLink = resolveCreatedHostedReviewLink(result.provider, result.number)
        if (activeWorktreeId && result.provider !== 'unsupported') {
          await updateWorktreeMeta(activeWorktreeId, createdLink.worktree)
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
            ...checksPanelCreatedReviewRefreshArgs(
              repo,
              branch,
              currentHeadOid,
              linkedReviewNumbers
            )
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
            commitAsCurrent: true
          })
          return
        }
        if (result.provider !== 'github') {
          await refreshHostedReviewCard(fetchHostedReviewForBranch, {
            ...checksPanelCreatedReviewRefreshArgs(
              repo,
              branch,
              currentHeadOid,
              linkedReviewNumbers
            )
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
      activeWorktreeId,
      branch,
      fallbackGitHubPRNumber,
      fetchGitLabDetails,
      fetchHostedReviewForBranch,
      linkedAzureDevOpsPR,
      linkedBitbucketPR,
      linkedGiteaPR,
      linkedGitLabMR,
      linkedPR,
      operationStore,
      refreshLinkedGitHubPullRequest,
      repo,
      setRightSidebarOpen,
      setRightSidebarTab,
      updateWorktreeMeta
    ]
  )
}
