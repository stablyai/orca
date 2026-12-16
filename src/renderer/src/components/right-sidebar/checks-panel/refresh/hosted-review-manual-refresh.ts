import { useCallback, useState } from 'react'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { githubProjectHost } from '../../../../../../shared/github/projects/project-identity'
import type { HostedReviewProvider } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { latestLookupGeneration } from '@/store/slices/hosted-review/refresh/lookup-generation-sequence'
import { refreshHostedReviewCard } from '@/store/slices/hosted-review/hosted-review-card-refresh'
import {
  getHostedReviewPropertiesVersion,
  refreshHostedReviewProperties
} from '@/runtime/source-control/reviews/hosted-review-properties-client'
import { refreshPullRequestSidebarDetails } from '../review-data/use-pull-request-sidebar-details'
import type { ChecksPanelManualRefreshInput } from './manual-refresh-dependencies'

/** Reviews and links name the provider first; an unlinked branch falls back to the remote's provider, not GitHub. */
export function checksPanelManualRefreshProvider(
  model: ChecksPanelManualRefreshInput
): HostedReviewProvider {
  return (
    model.activeReview?.provider ??
    model.hostedReview?.provider ??
    (model.isGitLabReviewContext
      ? 'gitlab'
      : model.linkedBitbucketPR != null
        ? 'bitbucket'
        : model.linkedAzureDevOpsPR != null
          ? 'azure-devops'
          : model.linkedGiteaPR != null
            ? 'gitea'
            : model.hostedReviewCreateProvider)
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
  model: ChecksPanelManualRefreshInput,
  repo: NonNullable<ChecksPanelManualRefreshInput['repo']>,
  branch: string,
  fallbackGitHubPR: number | null
) {
  return refreshHostedReviewCard(model.fetchHostedReviewForBranch, {
    repoPath: repo.path,
    repoId: repo.id,
    repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
    branch,
    currentHeadOid: model.activeWorktree?.head ?? null,
    admissionTier: 'interactive',
    userRefresh: true,
    linkedGitHubPR: model.linkedPR,
    fallbackGitHubPR,
    linkedGitLabMR: model.linkedGitLabMR,
    linkedBitbucketPR: model.linkedBitbucketPR,
    linkedAzureDevOpsPR: model.linkedAzureDevOpsPR,
    linkedGiteaPR: model.linkedGiteaPR
  })
}

export async function refreshChecksPanelHostedReview(
  model: ChecksPanelManualRefreshInput,
  provider: HostedReviewProvider,
  isCurrentRequest: () => boolean
): Promise<'review' | 'no-review' | 'superseded'> {
  const { repo, branch, activeGitLabReview, fetchGitLabDetails } = model
  if (!repo || !branch) {
    return 'superseded'
  }
  const refreshedReview = await refreshHostedReviewForClick(
    model,
    repo,
    branch,
    model.fallbackGitHubPRNumber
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
  const published = model.hostedReviewCacheKey
    ? useAppStore.getState().hostedReviewCache[model.hostedReviewCacheKey]
    : undefined
  const refreshedGitLabReview = published
    ? published.data?.provider === 'gitlab'
      ? published.data
      : null
    : refreshedReview?.provider === 'gitlab'
      ? refreshedReview
      : activeGitLabReview
  if (refreshedGitLabReview) {
    const refreshedProperties =
      repo.kind !== 'folder' && refreshedGitLabReview.gitlabProject
        ? refreshHostedReviewProperties(
            repo,
            {
              provider: 'gitlab',
              number: refreshedGitLabReview.number,
              projectRef: refreshedGitLabReview.gitlabProject
            },
            getHostedReviewPropertiesVersion(refreshedGitLabReview).version
          )
        : Promise.resolve(null)
    await Promise.all([
      fetchGitLabDetails({
        mrNumberOverride: refreshedGitLabReview.number,
        headShaOverride: refreshedGitLabReview.headSha,
        projectRefOverride: refreshedGitLabReview.gitlabProject,
        commitAsCurrent: true,
        isRequestCurrent: isCurrentRequest
      }),
      refreshedProperties
    ])
    return 'review'
  }
  // A lookup that finds no review keeps the current results: if the review is really gone, the
  // panel's review identity changes and the section owners reset and re-read.
  return 'no-review'
}

export function refreshGitHubSidebarCaches(repo: Repo, refreshedPR: PRInfo): Promise<unknown> {
  const detailsRead = refreshPullRequestSidebarDetails(repo, refreshedPR)
  const propertiesRead =
    repo.kind !== 'folder' && refreshedPR.prRepo
      ? refreshHostedReviewProperties(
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
      : Promise.resolve(null)
  return Promise.all([detailsRead, propertiesRead])
}
