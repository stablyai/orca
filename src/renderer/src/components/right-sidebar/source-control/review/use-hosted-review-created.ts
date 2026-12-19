import { useSourceControlScope } from '../panel/worktree-scope'
import { useCallback } from 'react'
import { toast } from 'sonner'
import {
  localizedHostedReviewCopy,
  resolveSupportedHostedReviewCopyProvider
} from '@/i18n/hosted-review-localized-copy'
import { translate } from '@/i18n/i18n'
import {
  reportCreatedHostedReviewLinkSaveFailure,
  resolveCreatedHostedReviewLink,
  type CreatedHostedReviewLinkOutcome
} from './source-control-created-review-link'
import type { SourceControlStoreActions } from '../listing/use-store-actions'
import type { SourceControlWorktreeContext } from '../listing/use-worktree-context'
import type { SourceControlStatusRefresh } from '../sync/use-status-refresh'
import type { SourceControlLinkedReviews } from './use-linked-reviews'
import type { SourceControlWorktreeOperationState } from '../panel/use-worktree-operation-state'
import { setCreatePrIntentNotice } from '../panel/worktree-operation-store'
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
  linkedAzureDevOpsPR: SourceControlLinkedReviews['linkedAzureDevOpsPR']
  linkedBitbucketPR: SourceControlLinkedReviews['linkedBitbucketPR']
  linkedGitHubPR: SourceControlLinkedReviews['linkedGitHubPR']
  linkedGitLabMR: SourceControlLinkedReviews['linkedGitLabMR']
  linkedGiteaPR: SourceControlLinkedReviews['linkedGiteaPR']
  operationStore?: SourceControlWorktreeOperationState['operationStore']
  refreshActiveGitStatusAfterMutation: SourceControlStatusRefresh['refreshActiveGitStatusAfterMutation']
  setRightSidebarOpen: SourceControlStoreActions['setRightSidebarOpen']
  setRightSidebarTab: SourceControlStoreActions['setRightSidebarTab']
  updateWorktreeMeta: SourceControlStoreActions['updateWorktreeMeta']
}) {
  const scope = useSourceControlScope()
  const checksTab = scope ? 'pr-checks' : 'checks'
  const handlePullRequestCreated = useCallback(
    async (
      result: CreatedHostedReview,
      context?: HostedReviewCreatedContext
    ): Promise<CreatedHostedReviewLinkOutcome> => {
      const repoPath = context?.repoPath ?? activeRepo?.path
      const repoId = context?.repoId ?? activeRepo?.id
      const branch = context?.branch ?? branchName
      const worktreeId = context?.worktreeId ?? activeWorktreeId ?? null
      const openChecks = context?.openChecks ?? true
      if (!repoPath || !repoId || !branch) {
        return { ok: true }
      }
      const copy = localizedHostedReviewCopy(
        resolveSupportedHostedReviewCopyProvider(result.provider)
      )
      try {
        const createdLink = resolveCreatedHostedReviewLink(
          result.provider,
          result.number,
          result.url,
          repoId
        )
        if (worktreeId && result.provider !== 'unsupported') {
          const saved = await updateWorktreeMeta(worktreeId, createdLink.worktree)
          if (!saved.ok) {
            const failure = reportCreatedHostedReviewLinkSaveFailure({
              provider: result.provider,
              number: result.number,
              url: result.url,
              worktreeId,
              saveError: saved.error
            })
            if (operationStore) {
              setCreatePrIntentNotice(operationStore, {
                tone: 'destructive',
                message: failure.error
              })
            }
            return failure
          }
        }
        if (openChecks) {
          setRightSidebarOpen(true)
          setRightSidebarTab(checksTab)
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
          return { ok: true }
        }
        if (result.provider !== 'github') {
          await fetchHostedReviewForBranch(repoPath, branch, {
            force: true,
            repoId,
            ...linkedReviewNumbers
          })
          return { ok: true }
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
              onClick: () => openAppHttpLink(result.url, { worktreeId })
            }
          }
        )
      }
      return { ok: true }
    },
    [
      checksTab,
      activeRepo,
      activeWorktreeId,
      branchName,
      fallbackGitHubPRNumber,
      fetchHostedReviewForBranch,
      fetchPRForBranch,
      linkedAzureDevOpsPR,
      linkedBitbucketPR,
      linkedGiteaPR,
      linkedGitHubPR,
      linkedGitLabMR,
      operationStore,
      setRightSidebarOpen,
      setRightSidebarTab,
      updateWorktreeMeta
    ]
  )

  const openHostedReviewInChecks = useCallback(() => {
    setRightSidebarOpen(true)
    setRightSidebarTab(checksTab)
  }, [checksTab, setRightSidebarOpen, setRightSidebarTab])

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
