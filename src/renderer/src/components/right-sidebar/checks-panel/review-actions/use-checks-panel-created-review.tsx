import { useCallback } from 'react'
import { useAppStore } from '@/store/index'
import { refreshHostedReviewCard } from '@/store/slices/hosted-review/hosted-review-card-refresh'
import {
  toPullRequestOpenProvider,
  trackPullRequestPageOpened
} from '../pull-request-sidebar-telemetry'
import { resolveCreatedHostedReviewLink } from '../../source-control/review/source-control-created-review-link'
import type { HostedReviewProvider } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { ChecksPanelControllerState } from '../panel/use-checks-panel-controller-state'
import type { ChecksPanelContextState } from '../review-state/use-checks-panel-context-state'
import type { ChecksPanelPollingState } from '../refresh/use-checks-panel-polling'
import type { ChecksPanelCheckAndReviewActionsState } from './use-checks-panel-check-and-review-actions'
import { createdReviewIsForeground } from '../../hosted-review/creation/created-review-foreground'

export type ChecksPanelCreatedReviewInput = Pick<
  ChecksPanelControllerState,
  | 'activeWorktree'
  | 'activeWorktreeId'
  | 'branch'
  | 'fetchHostedReviewForBranch'
  | 'repo'
  | 'setRightSidebarOpen'
  | 'setRightSidebarTab'
  | 'updateWorktreeMeta'
> &
  Pick<
    ChecksPanelContextState,
    | 'fallbackGitHubPRNumber'
    | 'linkedAzureDevOpsPR'
    | 'linkedBitbucketPR'
    | 'linkedGiteaPR'
    | 'linkedGitLabMR'
    | 'linkedPR'
  > &
  Pick<ChecksPanelPollingState, 'fetchGitLabDetails'> &
  Pick<ChecksPanelCheckAndReviewActionsState, 'refreshLinkedGitHubPullRequest'>

export function useChecksPanelCreatedReview(model: ChecksPanelCreatedReviewInput) {
  const {
    activeWorktree,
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
    refreshLinkedGitHubPullRequest,
    repo,
    setRightSidebarOpen,
    setRightSidebarTab,
    updateWorktreeMeta
  } = model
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
      if (createdReviewIsForeground(activeWorktreeId, panelShowsReview)) {
        const { rightSidebarOpen, rightSidebarTab } = useAppStore.getState()
        if (!rightSidebarOpen || rightSidebarTab !== 'checks') {
          trackPullRequestPageOpened({
            surface: 'sidebar',
            source: 'pr_created',
            has_review: true,
            provider: toPullRequestOpenProvider(result.provider)
          })
        }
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
            repoPath: repo.path,
            repoId: repo.id,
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
            commitAsCurrent: true
          })
          return
        }
        if (result.provider !== 'github') {
          await refreshHostedReviewCard(fetchHostedReviewForBranch, {
            repoPath: repo.path,
            repoId: repo.id,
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
      refreshLinkedGitHubPullRequest,
      repo,
      setRightSidebarOpen,
      setRightSidebarTab,
      updateWorktreeMeta
    ]
  )
}
