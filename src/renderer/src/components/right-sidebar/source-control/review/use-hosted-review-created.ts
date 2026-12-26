import { useSourceControlScope } from '../panel/worktree-scope'
import {
  forgetCreateReviewDraft,
  type WorktreeOperationStore
} from '../panel/worktree-operation-store'
import { useCallback } from 'react'
import { toast } from 'sonner'
import {
  localizedHostedReviewCopy,
  resolveSupportedHostedReviewCopyProvider
} from '@/i18n/hosted-review-localized-copy'
import { translate } from '@/i18n/i18n'
import { openPullRequestTab } from '@/lib/source-control/review/pull-request-tab'
import { resolveCreatedHostedReviewLink } from './source-control-created-review-link'
import type { SourceControlStoreActions } from '../listing/use-store-actions'
import type { SourceControlWorktreeContext } from '../listing/use-worktree-context'
import type { SourceControlStatusRefresh } from '../sync/use-status-refresh'
import type { SourceControlHostedReviewState } from './use-hosted-review-state'
import type { SourceControlLinkedReviews } from './use-linked-reviews'
import type {
  CreatedHostedReview,
  HostedReviewCreatedContext
} from './hosted-review-creation-state'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

export function useSourceControlHostedReviewCreated({
  activeRepo,
  activeWorktreeId,
  branchName,
  fallbackGitHubPRNumber,
  fetchHostedReviewForBranch,
  fetchPRForBranch,
  hostedReviewUrl,
  hostedReviewCreation,
  linkedAzureDevOpsPR,
  linkedBitbucketPR,
  linkedGitHubPR,
  linkedGitLabMR,
  linkedGiteaPR,
  operationStore,
  refreshActiveGitStatusAfterMutation,
  setRightSidebarOpen,
  setRightSidebarTab,
  updateWorktreeMeta
}: {
  activeRepo: SourceControlWorktreeContext['activeRepo']
  activeWorktreeId: string | null
  branchName: string
  fallbackGitHubPRNumber: SourceControlLinkedReviews['fallbackGitHubPRNumber']
  fetchHostedReviewForBranch: SourceControlStoreActions['fetchHostedReviewForBranch']
  fetchPRForBranch: SourceControlStoreActions['fetchPRForBranch']
  hostedReviewUrl?: string | null
  hostedReviewCreation: SourceControlHostedReviewState['hostedReviewCreation']
  linkedAzureDevOpsPR: SourceControlLinkedReviews['linkedAzureDevOpsPR']
  linkedBitbucketPR: SourceControlLinkedReviews['linkedBitbucketPR']
  linkedGitHubPR: SourceControlLinkedReviews['linkedGitHubPR']
  linkedGitLabMR: SourceControlLinkedReviews['linkedGitLabMR']
  linkedGiteaPR: SourceControlLinkedReviews['linkedGiteaPR']
  operationStore: WorktreeOperationStore
  refreshActiveGitStatusAfterMutation: SourceControlStatusRefresh['refreshActiveGitStatusAfterMutation']
  setRightSidebarOpen: SourceControlStoreActions['setRightSidebarOpen']
  setRightSidebarTab: SourceControlStoreActions['setRightSidebarTab']
  updateWorktreeMeta: SourceControlStoreActions['updateWorktreeMeta']
}) {
  const scope = useSourceControlScope()
  const openReview = useCallback(
    (worktreeId: string | null, fallbackUrl?: string | null): void => {
      if (scope?.presentation !== 'panel') {
        setRightSidebarOpen(true)
        setRightSidebarTab(scope ? 'pr-checks' : 'checks')
        return
      }
      if (
        worktreeId &&
        openPullRequestTab(worktreeId, {
          placementWorkspaceId: scope.placementWorkspaceId,
          executionHostId: scope.executionHostId
        })
      ) {
        return
      }
      if (fallbackUrl) {
        openAppHttpLink(fallbackUrl, { worktreeId: scope.placementWorkspaceId })
      }
    },
    [scope, setRightSidebarOpen, setRightSidebarTab]
  )
  const handlePullRequestCreated = useCallback(
    async (result: CreatedHostedReview, context?: HostedReviewCreatedContext): Promise<void> => {
      const repoPath = context?.repoPath ?? activeRepo?.path
      const repoId = context?.repoId ?? activeRepo?.id
      const branch = context?.branch ?? branchName
      const worktreeId = context?.worktreeId ?? activeWorktreeId ?? null
      const openChecks = context?.openChecks ?? true
      if (!repoPath || !repoId || !branch) {
        return
      }
      forgetCreateReviewDraft(operationStore, branch)
      const copy = localizedHostedReviewCopy(
        resolveSupportedHostedReviewCopyProvider(result.provider)
      )
      if (openChecks) {
        openReview(worktreeId, result.url)
      }
      try {
        const createdLink = resolveCreatedHostedReviewLink(
          result,
          hostedReviewCreation?.fork,
          branch
        )
        if (worktreeId && result.provider !== 'unsupported') {
          await updateWorktreeMeta(worktreeId, createdLink.worktree)
        }
        const linkedReviewNumbers = {
          linkedGitHubPR,
          fallbackGitHubPR: fallbackGitHubPRNumber,
          linkedGitLabMR,
          linkedBitbucketPR,
          linkedAzureDevOpsPR,
          linkedGiteaPR,
          ...createdLink.lookup
        }
        if (result.provider === 'gitlab') {
          await fetchHostedReviewForBranch(repoPath, branch, {
            force: true,
            repoId,
            ...linkedReviewNumbers
          })
          return
        }
        if (result.provider !== 'github') {
          await fetchHostedReviewForBranch(repoPath, branch, {
            force: true,
            repoId,
            ...linkedReviewNumbers
          })
          return
        }
        await Promise.all([
          fetchHostedReviewForBranch(repoPath, branch, {
            force: true,
            repoId,
            ...linkedReviewNumbers
          }),
          fetchPRForBranch(repoPath, branch, {
            force: true,
            repoId,
            worktreeId: worktreeId ?? undefined,
            linkedPRNumber: result.number,
            reason: 'post-push'
          })
        ])
      } catch {
        toast.warning(
          translate(
            'auto.components.right.sidebar.SourceControl.0453ca3a9a',
            '{{value0}} created, but Orca could not refresh it yet.',
            { value0: copy.titleLabel }
          ),
          {
            action: {
              label: translate(
                'auto.components.right.sidebar.SourceControl.812cb992ee',
                'Open on {{value0}}',
                { value0: copy.providerName }
              ),
              onClick: () =>
                openAppHttpLink(result.url, {
                  worktreeId: scope?.placementWorkspaceId ?? worktreeId
                })
            }
          }
        )
      }
    },
    [
      openReview,
      scope?.placementWorkspaceId,
      activeRepo,
      activeWorktreeId,
      branchName,
      fallbackGitHubPRNumber,
      fetchHostedReviewForBranch,
      fetchPRForBranch,
      hostedReviewCreation,
      linkedAzureDevOpsPR,
      linkedBitbucketPR,
      linkedGiteaPR,
      linkedGitHubPR,
      linkedGitLabMR,
      operationStore,
      updateWorktreeMeta
    ]
  )

  const openHostedReviewInChecks = useCallback(() => {
    openReview(activeWorktreeId, hostedReviewUrl)
  }, [activeWorktreeId, hostedReviewUrl, openReview])

  const handleBranchChangedByPullRequestGeneration = useCallback(async (): Promise<void> => {
    // AI detail generation may rebase; refresh moved HEAD before the user submits.
    await refreshActiveGitStatusAfterMutation()
  }, [refreshActiveGitStatusAfterMutation])

  return {
    handleBranchChangedByPullRequestGeneration,
    handlePullRequestCreated,
    openHostedReviewInChecks
  }
}

export type SourceControlHostedReviewCreated = ReturnType<
  typeof useSourceControlHostedReviewCreated
>
