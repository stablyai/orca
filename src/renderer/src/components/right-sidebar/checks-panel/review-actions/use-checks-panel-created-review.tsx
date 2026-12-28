import { useCallback } from 'react'
import { appStoreActions } from '@/store/actions'
import { refreshHostedReviewCard } from '@/store/slices/hosted-review/hosted-review-card-refresh'
import { resolveCreatedHostedReviewLink } from '../../source-control/review/source-control-created-review-link'
import { forgetCreateReviewDraft } from '../../source-control/panel/worktree-operation-store'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { HostedReviewProvider } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { createdReviewIsForeground } from '../../hosted-review/creation/created-review-foreground'
import type { ChecksPanelGroups } from '../panel/panel-groups'

export function useChecksPanelCreatedReview({
  workspace,
  review,
  polling
}: Pick<ChecksPanelGroups, 'workspace' | 'review' | 'polling'>) {
  const { activeWorktree, activeWorktreeId, branch, operationStore, repo } = workspace
  const {
    fetchHostedReviewForBranch,
    fetchPRForBranch,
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
        const linkedReviewNumbers = {
          linkedGitHubPR: linkedPR,
          fallbackGitHubPR: fallbackGitHubPRNumber,
          linkedGitLabMR,
          linkedBitbucketPR,
          linkedAzureDevOpsPR,
          linkedGiteaPR,
          ...createdLink.lookup
        }
        const repoOwnerExecutionHostId = getRepoExecutionHostId(repo)
        // Read before linking: the link changes the panel's context, which ends "Creating...".
        const read =
          result.provider === 'github'
            ? fetchPRForBranch(repo.path, branch, {
                force: true,
                repoId: repo.id,
                repoOwnerExecutionHostId,
                worktreeId: activeWorktreeId ?? undefined,
                linkedPRNumber: result.number,
                userRefresh: true
              }).then(() => null)
            : refreshHostedReviewCard(fetchHostedReviewForBranch, {
                repoPath: repo.path,
                repoId: repo.id,
                repoOwnerExecutionHostId,
                branch,
                currentHeadOid,
                ...linkedReviewNumbers
              })
        const refreshedReview = await read.catch(() => null)
        if (activeWorktreeId && result.provider !== 'unsupported') {
          await updateWorktreeMeta(activeWorktreeId, createdLink.worktree, {
            // Linking reads the review card itself unless the read above already did.
            suppressHostedReviewRefresh: refreshedReview !== null
          })
        }
        if (result.provider === 'gitlab' && panelShowsReview) {
          const gitLabReview = refreshedReview?.provider === 'gitlab' ? refreshedReview : null
          await fetchGitLabDetails({
            mrNumberOverride: result.number,
            headShaOverride: gitLabReview?.headSha,
            projectRefOverride: gitLabReview?.gitlabProject,
            commitAsCurrent: true
          })
        }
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
      fetchPRForBranch,
      linkedAzureDevOpsPR,
      linkedBitbucketPR,
      linkedGiteaPR,
      linkedGitLabMR,
      linkedPR,
      operationStore,
      repo,
      setRightSidebarOpen,
      setRightSidebarTab,
      updateWorktreeMeta
    ]
  )
}
