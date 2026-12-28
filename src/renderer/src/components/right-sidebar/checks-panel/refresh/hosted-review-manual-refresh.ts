import { useCallback, useState } from 'react'
import { appStoreActions } from '@/store/actions'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { githubProjectHost } from '#shared/github/projects/project-identity'
import type { HostedReviewProvider } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { Repo } from '#shared/repository/repo-types'
import type { HostedReviewPropertiesParams } from '#shared/rpc-contract/source-control/hosted-review-params'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { latestLookupGeneration } from '@/store/slices/hosted-review/refresh/lookup-generation-sequence'
import { refreshHostedReviewCard } from '@/store/slices/hosted-review/hosted-review-card-refresh'
import {
  getHostedReviewPropertiesCacheKey,
  getHostedReviewPropertiesVersion,
  hasHostedReviewPropertiesSubscriber,
  refreshHostedReviewProperties
} from '@/runtime/source-control/reviews/hosted-review-properties-client'
import {
  getSidebarWorkItemDetailsCacheKey,
  hasActivePullRequestSidebarDetailsSubscriber,
  refreshPullRequestSidebarDetails
} from '../review-data/use-pull-request-sidebar-details'
import type { ChecksPanelGroups } from '../panel/panel-groups'

/** Reviews and links name the provider first; an unlinked branch falls back to the remote's provider, not GitHub. */
export function checksPanelManualRefreshProvider({
  review,
  eligibility
}: Pick<ChecksPanelGroups, 'review' | 'eligibility'>): HostedReviewProvider {
  return (
    review.activeReview?.provider ??
    review.hostedReview?.provider ??
    (review.isGitLabReviewContext
      ? 'gitlab'
      : review.linkedBitbucketPR != null
        ? 'bitbucket'
        : review.linkedAzureDevOpsPR != null
          ? 'azure-devops'
          : review.linkedGiteaPR != null
            ? 'gitea'
            : eligibility.hostedReviewCreateProvider)
  )
}

/** A failed click's message, kept until a click succeeds, the context changes or a provider read issued after the failure answers. */
export function useChecksPanelManualRefreshFailure(
  panelContextKey: string,
  hostedReviewCacheKey: string
) {
  const [failure, setFailure] = useState<{
    contextKey: string
    message: string | null
    failedAfterGeneration: number
  }>({ contextKey: panelContextKey, message: null, failedAfterGeneration: 0 })
  if (failure.contextKey !== panelContextKey) {
    setFailure({ contextKey: panelContextKey, message: null, failedAfterGeneration: 0 })
  }
  // Last-good fallbacks and cache hits don't move this, so only a real provider read can clear the failure.
  const providerReadGeneration = useAppStoreKey('hostedReviewCache', (hostedReviewCache) =>
    hostedReviewCacheKey
      ? (hostedReviewCache[hostedReviewCacheKey]?.providerReadGeneration ?? 0)
      : 0
  )
  const setManualFailure = useCallback(
    (message: string | null) =>
      setFailure({
        contextKey: panelContextKey,
        message,
        failedAfterGeneration: latestLookupGeneration()
      }),
    [panelContextKey]
  )
  return {
    manualRefreshError:
      failure.contextKey === panelContextKey &&
      providerReadGeneration <= failure.failedAfterGeneration
        ? failure.message
        : null,
    setManualFailure
  }
}

/** The click's own review read: it never joins a read that began before the click. */
export function refreshHostedReviewForClick(
  { workspace, review }: Pick<ChecksPanelGroups, 'workspace' | 'review'>,
  repo: NonNullable<ChecksPanelGroups['workspace']['repo']>,
  branch: string,
  fallbackGitHubPR: number | null
) {
  return refreshHostedReviewCard(appStoreActions.fetchHostedReviewForBranch, {
    repoPath: repo.path,
    repoId: repo.id,
    repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
    branch,
    currentHeadOid: workspace.activeWorktree?.head ?? null,
    admissionTier: 'interactive',
    userRefresh: true,
    linkedGitHubPR: review.linkedPR,
    fallbackGitHubPR,
    linkedGitLabMR: review.linkedGitLabMR,
    linkedBitbucketPR: review.linkedBitbucketPR,
    linkedAzureDevOpsPR: review.linkedAzureDevOpsPR,
    linkedGiteaPR: review.linkedGiteaPR
  })
}

function warmObservedHostedReviewProperties(
  repo: Repo,
  target: HostedReviewPropertiesParams['target'],
  reviewVersion: string
): void {
  // Demand-gate warming on an active key subscriber so unobserved Refreshes issue 0 properties RPCs.
  if (!hasHostedReviewPropertiesSubscriber(getHostedReviewPropertiesCacheKey(repo, target))) {
    return
  }
  void refreshHostedReviewProperties(repo, target, reviewVersion).catch(() => {})
}

export async function refreshChecksPanelHostedReview(
  groups: Pick<ChecksPanelGroups, 'workspace' | 'review' | 'polling'>,
  provider: HostedReviewProvider,
  isCurrentRequest: () => boolean
): Promise<'review' | 'no-review' | 'superseded'> {
  const { workspace, review, polling } = groups
  const { repo, branch } = workspace
  const { activeGitLabReview } = review
  const { fetchGitLabDetails } = polling
  if (!repo || !branch) {
    return 'superseded'
  }
  const refreshedReview = await refreshHostedReviewForClick(
    groups,
    repo,
    branch,
    review.fallbackGitHubPRNumber
  )
  if (!isCurrentRequest()) {
    return 'superseded'
  }
  if (provider !== 'gitlab') {
    return 'review'
  }
  // The published card is the panel's selection. A newer lookup (a title save, say) can publish a
  // replacement while this click waits; a late click must not claim details for the review it
  // replaced. Its own card and the captured review are only the fallback when nothing is published.
  const published = review.hostedReviewCacheKey
    ? useAppStore.getState().hostedReviewCache[review.hostedReviewCacheKey]
    : undefined
  const refreshedGitLabReview = published
    ? published.data?.provider === 'gitlab'
      ? published.data
      : null
    : refreshedReview?.provider === 'gitlab'
      ? refreshedReview
      : activeGitLabReview
  if (refreshedGitLabReview) {
    if (repo.kind !== 'folder' && refreshedGitLabReview.gitlabProject) {
      warmObservedHostedReviewProperties(
        repo,
        {
          provider: 'gitlab',
          number: refreshedGitLabReview.number,
          projectRef: refreshedGitLabReview.gitlabProject
        },
        getHostedReviewPropertiesVersion(refreshedGitLabReview).version
      )
    }
    await fetchGitLabDetails({
      mrNumberOverride: refreshedGitLabReview.number,
      headShaOverride: refreshedGitLabReview.headSha,
      projectRefOverride: refreshedGitLabReview.gitlabProject,
      commitAsCurrent: true,
      isRequestCurrent: isCurrentRequest
    })
    return 'review'
  }
  // A lookup that finds no review keeps the current results: if the review is really gone, the
  // panel's review identity changes and the section owners reset and re-read.
  return 'no-review'
}

export function refreshGitHubSidebarCaches(repo: Repo, refreshedPR: PRInfo): Promise<unknown> {
  if (repo.kind !== 'folder' && refreshedPR.prRepo) {
    warmObservedHostedReviewProperties(
      repo,
      {
        provider: 'github',
        number: refreshedPR.number,
        prRepo: {
          host: githubProjectHost(refreshedPR.prRepo.host),
          owner: refreshedPR.prRepo.owner,
          repo: refreshedPR.prRepo.repo
        }
      },
      getHostedReviewPropertiesVersion(refreshedPR).version
    )
  }
  if (
    !hasActivePullRequestSidebarDetailsSubscriber(
      getSidebarWorkItemDetailsCacheKey(repo, refreshedPR)
    )
  ) {
    return Promise.resolve()
  }
  return refreshPullRequestSidebarDetails(repo, refreshedPR)
}
