import { useCallback, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { GitHubPRFileViewedState } from '../../../../../src/shared/github/pull-requests/pull-request-types'
import { useWorkspaceExecutionHost } from '../../../navigation/workspace-execution-host'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useHostQuery } from '../../../query/host-query'
import { useLastShownData } from '../../../query/use-last-shown-data'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import {
  NO_BRANCH,
  NO_CHECKS,
  NO_PR,
  prBranchReviewQuery,
  prChecksQuery,
  prDetailsQuery,
  prDetailsRepo,
  prRepoParams,
  type PrChecksInput,
  type PrDetailsInput,
  type PrQueryScope,
  type PrSlice
} from './mobile-pr-queries'
import { prSidebarResourceKey, type PrSidebarProvider } from './mobile-pr-sidebar-state'
import {
  assemblePrSidebarState,
  patchPrSidebarFileViewed,
  rereadSidebarSlices
} from './pr-sidebar-slice-operations'
import {
  isSidebarQueryReadFailed,
  useGitLabMrSidebarRead,
  useHostedReviewProviderRead,
  usePrDetailsUpdatedAtSync,
  usePrSidebarDemand
} from './use-gitlab-mr-sidebar-read'
import { useMobilePrMergeabilityRecheck } from './use-mobile-pr-mergeability-recheck'

export type PrSidebarControllerInput = {
  hostId: string
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  branch: string | null
  headSha: string | null
  /** What the screen always shows; other parts load when asked for. */
  demand?: 'summary' | 'details'
}

export type PrSidebarLoadOptions = {
  // Body and comments load only once a PR screen shows them; the hub chip needs just the PR and its checks.
  includeDetails?: boolean
  /** The user's explicit Refresh: every part is read again, past the host's caches. */
  refresh?: boolean
}

export function buildMobilePrSidebarIdentity(args: {
  worktreeId: string
  branch: string | null
}): string | null {
  return args.branch ? `${args.worktreeId}\u0000${args.branch}` : null
}

export function useMobilePrSidebarController(input: PrSidebarControllerInput) {
  const { hostId, client, worktreeId, branch, headSha } = input
  const t = useMobileTranslation()
  const queryClient = useQueryClient()
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const target = useMemo(() => ({ exec, worktree: worktreeId }), [exec, worktreeId])
  const host = useMemo(() => ({ hostId, client }), [hostId, client])
  const identity = buildMobilePrSidebarIdentity(input)
  const scope = identity && `${hostId}\u0000${exec}\u0000${identity}`

  const { demanded, detailsDemanded, raiseDemand } = usePrSidebarDemand(scope, input.demand)
  const [showPRSidebar, setShowPRSidebar] = useState(false)

  const {
    provider,
    supportedProvider,
    isGithubRepo,
    isSupportedRepo,
    probeLoaded,
    refreshRepoProbe: refreshPRSidebarRepoProbe
  } = useHostedReviewProviderRead({ queryClient, host, target, worktreeId })
  const reviewScope = scope && `${scope}\u0000${supportedProvider ?? 'none'}`

  const branchInput = useMemo(
    () =>
      branch && supportedProvider ? { branch, head: headSha, provider: supportedProvider } : null,
    [branch, headSha, supportedProvider]
  )
  const reviewQuery = useHostQuery(prBranchReviewQuery, host, target, branchInput ?? NO_BRANCH, {
    enabled: demanded && isSupportedRepo && branchInput !== null
  })
  const shownReview = useLastShownData(reviewQuery.data, reviewScope)
  const reviewProvider: PrSidebarProvider =
    shownReview?.kind === 'found'
      ? (shownReview.provider ?? supportedProvider ?? 'github')
      : (supportedProvider ?? 'github')
  const shown = demanded && isSupportedRepo && branch !== null
  // GitHub's settled mergeability reaches the merge control and the next step through the same PR.
  const review = useMobilePrMergeabilityRecheck(input, target, shownReview, reviewProvider, shown)
  const pr = review?.kind === 'found' ? review.pr : null
  const isGitLabReview = reviewProvider === 'gitlab'
  const gitlabProject = review?.kind === 'found' ? (review.gitlabProject ?? null) : null
  const resource = pr ? prSidebarResourceKey(pr, reviewProvider, gitlabProject) : null

  const checksInput = useMemo(
    (): PrChecksInput | null =>
      pr && reviewProvider === 'github'
        ? {
            ...prRepoParams(pr.prRepo),
            number: pr.number,
            // Creating a PR may first commit, so its fetched head is fresher than the cached git status.
            head: pr.headSha ?? headSha ?? null
          }
        : null,
    [pr, headSha, reviewProvider]
  )
  const checksQuery = useHostQuery(prChecksQuery, host, target, checksInput ?? NO_CHECKS, {
    enabled: demanded && checksInput !== null
  })
  const githubChecks = useLastShownData(
    checksQuery.data,
    reviewScope && resource && `${reviewScope}\u0000${resource}`
  )

  const detailsInput = useMemo((): PrDetailsInput | null => {
    if (!pr || reviewProvider !== 'github') {
      return null
    }
    const repository = prDetailsRepo(pr)
    return repository ? { ...prRepoParams(repository), number: pr.number } : null
  }, [pr, reviewProvider])
  const detailsQuery = useHostQuery(prDetailsQuery, host, target, detailsInput ?? NO_PR, {
    enabled: detailsDemanded && detailsInput !== null
  })

  const { gitlabDetailsInput, gitlabChecksQuery, gitlabDetailsQuery, gitlabData, gitlabChecks } =
    useGitLabMrSidebarRead({
      queryClient,
      host,
      target,
      pr,
      reviewProvider,
      gitlabProject,
      demanded,
      detailsDemanded,
      scope: reviewScope,
      resource
    })
  const checks = isGitLabReview ? gitlabChecks : githubChecks

  usePrDetailsUpdatedAtSync({
    queryClient,
    hostId,
    target,
    isGitLabRepo: isGitLabReview,
    detailsInput,
    gitlabDetailsInput,
    prUpdatedAt: pr?.updatedAt,
    detailsUpdatedAt: isGitLabReview
      ? gitlabDetailsQuery.data?.details.item.updatedAt
      : detailsQuery.data?.item.updatedAt,
    detailsReadAt: isGitLabReview ? gitlabDetailsQuery.dataUpdatedAt : detailsQuery.dataUpdatedAt,
    reviewReadAt: reviewQuery.dataUpdatedAt
  })

  const reviewFailed = isSidebarQueryReadFailed(reviewQuery)
  const reviewError = reviewQuery.error
  const activeGitLabChecksQuery = detailsDemanded ? gitlabDetailsQuery : gitlabChecksQuery
  const checksFailed =
    (isGitLabReview
      ? isSidebarQueryReadFailed(activeGitLabChecksQuery)
      : isSidebarQueryReadFailed(checksQuery)) && !checks
  const checksError = isGitLabReview ? activeGitLabChecksQuery.error : checksQuery.error
  const details = isGitLabReview ? gitlabDetailsQuery.data?.details : detailsQuery.data
  const detailsFailed = isGitLabReview
    ? isSidebarQueryReadFailed(gitlabDetailsQuery)
    : isSidebarQueryReadFailed(detailsQuery)
  const state = useMemo(
    () =>
      assemblePrSidebarState({
        shown,
        review,
        reviewFailed,
        reviewError,
        checks,
        checksFailed,
        checksError,
        details,
        detailsFailed,
        detailsDemanded,
        isGitLabRepo: isGitLabReview,
        gitlabData,
        gitlabProject,
        reviewProvider,
        t
      }),
    [
      shown,
      review,
      reviewFailed,
      reviewError,
      checks,
      checksFailed,
      checksError,
      details,
      detailsFailed,
      detailsDemanded,
      isGitLabReview,
      gitlabData,
      gitlabProject,
      reviewProvider,
      t
    ]
  )

  const gitlabDetailsFetching = isGitLabReview && gitlabDetailsQuery.isFetching
  const scopeQueries = useMemo(
    (): PrQueryScope => ({
      provider: reviewProvider,
      host,
      target,
      branchInput,
      checksInput,
      detailsInput,
      gitlabDetailsInput,
      gitlabDetailsFetching
    }),
    [
      reviewProvider,
      host,
      target,
      branchInput,
      checksInput,
      detailsInput,
      gitlabDetailsInput,
      gitlabDetailsFetching
    ]
  )

  // A live read of each part a write or Refresh changed; failures keep what is shown.
  const rereadPRSlices = useCallback(
    async (slices: readonly PrSlice[]): Promise<void> => {
      if (!client || !isSupportedRepo) {
        return
      }
      await rereadSidebarSlices({
        queryClient,
        hostId,
        client,
        target,
        isGitLabRepo: isGitLabReview,
        branchInput: scopeQueries.branchInput,
        checksInput: scopeQueries.checksInput,
        detailsInput: scopeQueries.detailsInput,
        gitlabDetailsInput: scopeQueries.gitlabDetailsInput ?? null,
        slices
      })
    },
    [client, hostId, isGitLabReview, isSupportedRepo, queryClient, scopeQueries, target]
  )

  const refetchPRSidebar = useCallback(
    async (options?: PrSidebarLoadOptions): Promise<void> => {
      const includeDetails = options?.includeDetails ?? true
      raiseDemand(includeDetails)
      // A first ask starts the reads by enabling them; a fresh cache answers without one.
      if (!demanded) {
        return
      }
      // Refresh reads every part; otherwise the summary, plus details a Retry asks for after they failed.
      const details = includeDetails && (options?.refresh || detailsFailed)
      await rereadPRSlices([
        'summary',
        ...(options?.refresh ? ['checks' as const] : []),
        ...(details ? ['details' as const] : [])
      ])
    },
    [demanded, detailsFailed, raiseDemand, rereadPRSlices]
  )

  // Asking for details only enables their read; a failed one is read again by Retry or Refresh, never in a loop.
  const ensurePrSidebarDetails = useCallback(() => raiseDemand(true), [raiseDemand])

  const openPRSidebar = useCallback(() => {
    // Opening is full demand even when loaded content needs no request now.
    raiseDemand(true)
    setShowPRSidebar(true)
  }, [raiseDemand])

  const retryPRSidebar = useCallback(() => {
    raiseDemand(true)
    void rereadPRSlices(['summary', 'checks', 'details'])
  }, [raiseDemand, rereadPRSlices])

  const patchPrFileViewed = useCallback(
    (pullRequestId: string, path: string, viewed: GitHubPRFileViewedState) =>
      patchPrSidebarFileViewed({
        queryClient,
        hostId,
        target,
        detailsInput,
        pullRequestId,
        path,
        viewed
      }),
    [detailsInput, hostId, queryClient, target]
  )

  return {
    prSidebarState: state,
    prSidebarProvider: provider,
    prSidebarIsSupportedRepo: isSupportedRepo,
    prSidebarIsGithubRepo: isGithubRepo,
    prSidebarRepoProbeLoaded: probeLoaded,
    prQueries: scopeQueries,
    refreshPRSidebarRepoProbe,
    showPRSidebar,
    setShowPRSidebar,
    openPRSidebar,
    retryPRSidebar,
    refetchPRSidebar,
    rereadPRSlices,
    ensurePrSidebarDetails,
    patchPrFileViewed
  }
}

export type MobilePrSidebarController = ReturnType<typeof useMobilePrSidebarController>
