import type { QueryClient } from '@tanstack/react-query'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type {
  CheckStatus,
  GitHubPRFileViewedState
} from '#shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import type { GitLabProjectRef } from '#shared/gitlab/gitlab-types'
import type { Translate } from '../../../i18n/mobile-i18n'
import { localizeGitHubTargetError } from '../github-operations/github-target-invocation'
import { readHostQueryLive } from '../../../query/host-query'
import { hostQueryKey, type HostQueryTarget } from '../../../query/host-query-key'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  gitlabMrChecksQuery,
  gitlabMrDetailsQuery,
  type GitLabMrDetailsInput,
  type GitLabMrSidebarDetails
} from './mobile-gitlab-mr-queries'
import {
  patchPrDetails,
  prBranchReviewQuery,
  prChecksQuery,
  prDetailsQuery,
  type PrBranchInput,
  type PrChecksInput,
  type PrDetailsInput,
  type PrSlice
} from './mobile-pr-queries'
import {
  emptyPrSidebarDetails,
  prSidebarFailureState,
  type PrBranchReview,
  type PrSidebarProvider,
  type PrSidebarState
} from './mobile-pr-sidebar-state'

export function assemblePrSidebarState(args: {
  shown: boolean
  review: PrBranchReview | undefined
  reviewFailed: boolean
  reviewError: unknown
  checks: PRCheckDetail[] | undefined
  checksReadError: Error | null
  details: GitHubWorkItemDetails | undefined
  detailsFailed: boolean
  detailsDemanded: boolean
  isGitLabRepo: boolean
  gitlabData: GitLabMrSidebarDetails | undefined
  gitlabPipelineCheckStatus?: CheckStatus
  gitlabProject: GitLabProjectRef | null
  reviewProvider: PrSidebarProvider
  t: Translate
}): PrSidebarState {
  if (!args.shown) {
    return { kind: 'hidden' }
  }
  if (!args.review) {
    if (!args.reviewFailed) {
      return { kind: 'loading' }
    }
    const failure = prSidebarFailureState(args.reviewError, args.t)
    return {
      ...failure,
      message: localizeGitHubTargetError(failure.message, args.t) ?? failure.message
    }
  }
  const marked = args.reviewFailed ? { refreshFailed: true as const } : {}
  if (args.review.kind === 'none') {
    return { kind: 'none', ...marked }
  }
  if (!args.checks && !args.checksReadError) {
    return { kind: 'loading' }
  }
  const resolvedProject = args.isGitLabRepo
    ? (args.gitlabData?.projectRef ?? args.gitlabProject)
    : null
  return {
    kind: 'ready',
    data: {
      provider: args.reviewProvider,
      pr: args.review.pr,
      details:
        args.details ??
        (args.detailsDemanded && args.detailsFailed ? emptyPrSidebarDetails(args.review.pr) : null),
      checks: args.checks ?? [],
      checksError:
        !args.checks && args.checksReadError?.message
          ? (localizeGitHubTargetError(args.checksReadError.message, args.t) ??
            args.checksReadError.message)
          : null,
      pushTarget: args.review.pushTarget,
      linkedReviewNumber: args.review.linkedPRNumber ?? null,
      ...(args.isGitLabRepo
        ? {
            gitlabProject: resolvedProject,
            ...(args.gitlabPipelineCheckStatus
              ? { gitlabPipelineCheckStatus: args.gitlabPipelineCheckStatus }
              : {}),
            gitlabApprovalState: args.gitlabData?.approvalState ?? null,
            gitlabReviewers: args.gitlabData?.reviewers ?? null
          }
        : {})
    },
    ...marked
  }
}

export function patchPrSidebarFileViewed(args: {
  queryClient: QueryClient
  hostId: string
  target: HostQueryTarget
  detailsInput: PrDetailsInput | null
  pullRequestId: string
  path: string
  viewed: GitHubPRFileViewedState
}): void {
  if (!args.detailsInput) {
    return
  }
  patchPrDetails(
    args.queryClient,
    hostQueryKey(args.hostId, prDetailsQuery.family, args.target, args.detailsInput),
    (details) =>
      details.files && details.pullRequestId === args.pullRequestId
        ? {
            ...details,
            files: details.files.map((file) =>
              file.path === args.path ? { ...file, viewerViewedState: args.viewed } : file
            )
          }
        : details
  )
}

export async function rereadSidebarSlices(args: {
  queryClient: QueryClient
  hostId: string
  client: RpcClient
  target: HostQueryTarget
  isGitLabRepo: boolean
  branchInput: PrBranchInput | null
  checksInput: PrChecksInput | null
  detailsInput: PrDetailsInput | null
  gitlabDetailsInput: GitLabMrDetailsInput | null
  slices: readonly PrSlice[]
}): Promise<void> {
  const live = { replace: true }
  const reader = { hostId: args.hostId, client: args.client }
  const { queryClient, target, slices, isGitLabRepo } = args
  const readGitLabDetails = slices.includes('details')
  await Promise.allSettled([
    slices.includes('summary') && args.branchInput
      ? readHostQueryLive(queryClient, prBranchReviewQuery, reader, target, args.branchInput, live)
      : null,
    isGitLabRepo
      ? (slices.includes('checks') || slices.includes('details')) && args.gitlabDetailsInput
        ? readHostQueryLive(
            queryClient,
            readGitLabDetails ? gitlabMrDetailsQuery : gitlabMrChecksQuery,
            reader,
            target,
            args.gitlabDetailsInput,
            live
          ).then((data) => {
            const gitlabInput = readGitLabDetails ? args.gitlabDetailsInput : null
            if (!gitlabInput) {
              return
            }
            const key = (family: string) => hostQueryKey(args.hostId, family, target, gitlabInput)
            const checksKey = key(gitlabMrChecksQuery.family)
            const updatedAt =
              queryClient.getQueryState(key(gitlabMrDetailsQuery.family))?.dataUpdatedAt ??
              Date.now()
            if (updatedAt > (queryClient.getQueryState(checksKey)?.dataUpdatedAt ?? 0)) {
              queryClient.setQueryData(checksKey, data, { updatedAt })
            }
          })
        : null
      : slices.includes('checks') && args.checksInput
        ? readHostQueryLive(queryClient, prChecksQuery, reader, target, args.checksInput, live)
        : null,
    !isGitLabRepo && slices.includes('details') && args.detailsInput
      ? readHostQueryLive(queryClient, prDetailsQuery, reader, target, args.detailsInput, live)
      : null
  ])
}
