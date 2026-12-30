import { replaceEqualDeep, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { hostReadIntent } from '../../../query/host-read-intent'
import type { PRCheckDetail } from '../../../../../src/shared/github/checks/check-types'
import {
  acceptPRCheckObservation,
  completePRCheckOwnerScope,
  projectPRCheckOwner
} from '../../../../../src/shared/github/checks/complete-pr-check-owner'
import type {
  GitHubAssignableUser,
  PRInfo
} from '../../../../../src/shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../src/shared/github/repositories/repository-identity'
import {
  matchesGitHubWorkItemTarget,
  resolveGitHubWorkItemTarget
} from '../../../../../src/shared/github/work-items/work-item-target'
import { keepLoadedDescription } from '../../../../../src/shared/github/work-items/keep-loaded-description'
import type { GitHubWorkItemDetails } from '../../../../../src/shared/github/work-items/work-item-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../src/shared/execution-host/execution-host'
import { worktreeIdsEqual } from '../../../../../src/shared/worktree/id'
import {
  defineHostQuery,
  type HostQuerySignal,
  type HostSignalEvent
} from '../../../query/host-query'
import { hostQueryKey, type HostQueryTarget } from '../../../query/host-query-key'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  clearMobileWorktreeReviewLink,
  fetchWorktreeGitHubPRLink
} from '../creation/mobile-pr-link'
import {
  fetchAssignableUsers,
  fetchHostedReviewForBranch,
  fetchPRChecks,
  fetchPRForBranch,
  fetchWorkItemDetails
} from '../github-operations/github-pr-rpc'
import type { GitHubPrRepoSlug } from '../github-operations/github-pr-repo-slug'
import {
  loadPrBranchReview,
  type PrBranchReview,
  type PrSidebarProvider
} from './mobile-pr-sidebar-state'
import type { PrActionBusyKey } from './actions/pr-actions-engine'
import {
  gitlabMrDetailsQuery,
  type GitLabMrDetailsInput,
  type GitLabMrSidebarDetails
} from './mobile-gitlab-mr-queries'

export {
  gitlabAssignableUsersQuery,
  gitlabMrChecksQuery,
  hostedReviewProviderQuery,
  NO_GITLAB_MR,
  type GitLabMrDetailsInput,
  type GitLabMrSidebarDetails
} from './mobile-gitlab-mr-queries'

/** A PR repository as flat key params; null when the host decides (the workspace's own repo). */
type PrRepoParams = { owner: string | null; name: string | null; host: string | null }

export function prRepoParams(repo: GitHubOwnerRepo | GitHubPrRepoSlug | null | undefined) {
  return {
    owner: repo?.owner ?? null,
    name: repo?.repo ?? null,
    host: repo?.host ?? null
  } satisfies PrRepoParams
}

export function prRepoSlug(params: PrRepoParams): GitHubPrRepoSlug | null {
  return params.owner && params.name
    ? { owner: params.owner, repo: params.name, ...(params.host ? { host: params.host } : {}) }
    : null
}

/** The repository a PR's details and comments belong to: its own repo, or the one its URL names. */
export function prDetailsRepo(pr: PRInfo): GitHubOwnerRepo | null {
  return resolveGitHubWorkItemTarget({ ...pr, type: 'pr' })?.repository ?? null
}

export type PrBranchInput = {
  branch: string
  head: string | null
  provider?: PrSidebarProvider
}
export type PrChecksInput = PrRepoParams & { number: number; head: string | null }
export type PrDetailsInput = PrRepoParams & { number: number }

/** What a write changed, so only that part is read again. */
export type PrSlice = 'summary' | 'checks' | 'details'

// State, merge and auto-merge live in the summary; reviewers also in the details; a rerun only moves checks.
export function prActionSlices(action: PrActionBusyKey): readonly PrSlice[] {
  switch (action.kind) {
    case 'reviewer':
      return ['summary', 'details']
    case 'rerun':
      return ['checks']
    case 'merge':
    case 'autoMerge':
    case 'state':
      return ['summary']
  }
}

/** The reads behind the shown PR, for the tab's polling and writes. */
export type PrQueryScope = {
  provider?: PrSidebarProvider
  host: { hostId: string; client: RpcClient | null }
  target: HostQueryTarget
  branchInput: PrBranchInput | null
  checksInput: PrChecksInput | null
  detailsInput: PrDetailsInput | null
  gitlabDetailsInput?: GitLabMrDetailsInput | null
  gitlabDetailsFetching?: boolean
}

// Stand-in inputs for a disabled observer while there is no branch or PR yet.
export const NO_BRANCH: PrBranchInput = { branch: '', head: null, provider: 'github' }
export const NO_PR: PrDetailsInput = { owner: null, name: null, host: null, number: 0 }
export const NO_CHECKS: PrChecksInput = { ...NO_PR, head: null }

// A summary read without a check rollup keeps the complete observation it already had for the same head.
function keepCheckObservation(
  next: PrBranchReview,
  previous: PrBranchReview | undefined
): PrBranchReview {
  if (next.kind !== 'found' || previous?.kind !== 'found' || next.pr.checksSummary) {
    return next
  }
  const scope = completePRCheckOwnerScope(next.pr)
  if (scope === undefined || scope !== completePRCheckOwnerScope(previous.pr)) {
    return next
  }
  const pr = acceptPRCheckObservation(next.pr, previous.pr, {
    scope,
    complete: true,
    current: true
  })
  return pr ? { ...next, pr } : next
}

// The desktop's own workspaces only: a relayed server's PR refreshes never reach this stream.
function namesThisCheckout(event: HostSignalEvent, target: HostQueryTarget): boolean {
  return (
    event.type === 'pullRequestChanged' &&
    target.exec === LOCAL_EXECUTION_HOST_ID &&
    worktreeIdsEqual(event.worktreeId, target.worktree ?? '')
  )
}

// Sent when a desktop PR refresh sees the PR change; changes no desktop refresh sees still wait for focus or the poll.
const pullRequestChangedSignal: HostQuerySignal = {
  events: ['pullRequestChanged'],
  floorMs: 1_000,
  matches: namesThisCheckout
}

export const prBranchReviewQuery = defineHostQuery({
  family: 'pr.forBranch',
  // Default structural sharing copies the PR without its complete-check receipt.
  structuralSharing: false,
  keepCached: (next: PrBranchReview, cached: PrBranchReview | undefined) => {
    if (next.kind !== 'found' || cached?.kind !== 'found') {
      return replaceEqualDeep(cached, next)
    }
    const shared = replaceEqualDeep(cached, next)
    if (
      shared.pr === cached.pr &&
      completePRCheckOwnerScope(cached.pr) === completePRCheckOwnerScope(next.pr)
    ) {
      return shared
    }
    const pr = projectPRCheckOwner(next.pr, {
      ...shared.pr,
      ...(next.pr.checksSummary && { checksSummary: next.pr.checksSummary })
    })
    return { ...shared, pr }
  },
  staleTime: 30_000,
  refetchOnWindowFocus: true,
  signal: pullRequestChangedSignal,
  fetch: async (client, target, input: PrBranchInput, previous: PrBranchReview | undefined, read) =>
    keepCheckObservation(
      await loadPrBranchReview(
        {
          fetchForBranch: (wt, args) => fetchHostedReviewForBranch(client, wt, args),
          fetchWorktreeGitHubPRLink: (wt) => fetchWorktreeGitHubPRLink(client, wt),
          clearWorktreeReviewLink: (wt, shouldApply) =>
            clearMobileWorktreeReviewLink(client, wt, shouldApply),
          fetchPRForBranch: (wt, args) => fetchPRForBranch(client, wt, args)
        },
        {
          worktreeId: target.worktree ?? '',
          branch: input.branch,
          provider: input.provider ?? 'github',
          headSha: input.head,
          // Only an action's read re-learns host status; revalidations reuse what this connection knows.
          refresh: read.live,
          intent: hostReadIntent(read, previous),
          previous
        }
      ),
      previous
    )
})

export const prChecksQuery = defineHostQuery({
  family: 'pr.checks',
  staleTime: 15_000,
  refetchOnWindowFocus: true,
  // The event also fires when the checks rollup moves, which the summary alone can't list.
  signal: pullRequestChangedSignal,
  fetch: async (client, target, input: PrChecksInput, previous, read): Promise<PRCheckDetail[]> => {
    const outcome = await fetchPRChecks(client, target.worktree ?? '', {
      prNumber: input.number,
      headSha: input.head,
      // Fork checks must use the PR's own repo identity.
      prRepo: prRepoSlug(input),
      refresh: read.live,
      background: hostReadIntent(read, previous) === 'background'
    })
    if (!outcome.ok) {
      throw new Error(outcome.error)
    }
    return outcome.result
  }
})

// Body, comments, files and reviewers cost the host most of a PR read, so they are re-read only when the
// PR's updatedAt moves, on Refresh and after a write that changed them.
export const prDetailsQuery = defineHostQuery({
  family: 'pr.details',
  staleTime: Infinity,
  keepCached: keepLoadedDescription,
  fetch: async (
    client,
    target,
    input: PrDetailsInput,
    _previous: GitHubWorkItemDetails | undefined,
    read
  ): Promise<GitHubWorkItemDetails> => {
    const repository = prRepoSlug(input)
    if (!repository) {
      throw new Error('Unable to identify this pull request. Open it again.')
    }
    const outcome = await fetchWorkItemDetails(client, target.worktree ?? '', {
      prNumber: input.number,
      prRepo: repository,
      refresh: read.live
    })
    if (!outcome.ok) {
      throw new Error(outcome.error)
    }
    const requested = { repository, type: 'pr' as const, number: input.number }
    if (!matchesGitHubWorkItemTarget(outcome.result?.item, requested)) {
      throw new Error('Unable to load pull request details.')
    }
    // matchesGitHubWorkItemTarget rejects a null result.
    return outcome.result!
  }
})

// The desktop has no cache for this list, so one read per repository serves every reviewers sheet.
export const prAssignableUsersQuery = defineHostQuery({
  family: 'github.assignableUsers',
  staleTime: 10 * 60_000,
  fetch: async (client, target, input: PrRepoParams): Promise<GitHubAssignableUser[]> => {
    const repo = prRepoSlug(input)
    const outcome = await fetchAssignableUsers(client, target.worktree ?? '', repo)
    if (!outcome.ok) {
      throw new Error(outcome.error)
    }
    return outcome.result
  }
})

/** Rewrites the cached details in place (GitHub or GitLab); a missing entry stays missing. */
export function patchPrDetails(
  queryClient: QueryClient,
  detailsKey: QueryKey,
  patch: (details: GitHubWorkItemDetails) => GitHubWorkItemDetails
): void {
  const previousUpdatedAt = queryClient.getQueryState(detailsKey)?.dataUpdatedAt
  queryClient.setQueryData<GitHubWorkItemDetails | GitLabMrSidebarDetails>(
    detailsKey,
    (entry) => {
      if (!entry) {
        return entry
      }
      if ('details' in entry) {
        return { ...entry, details: patch(entry.details) }
      }
      return patch(entry)
    },
    previousUpdatedAt ? { updatedAt: previousUpdatedAt } : undefined
  )
}

/** Rewrites the cached PR summary in place; a branch with no PR stays as it is. */
export function patchPrSummary(
  queryClient: QueryClient,
  branchKey: QueryKey,
  patch: (pr: PRInfo) => PRInfo
): void {
  queryClient.setQueryData<PrBranchReview>(branchKey, (review) =>
    review?.kind === 'found' ? { ...review, pr: patch(review.pr) } : review
  )
}

/** The cache keys a write patches: the shown PR's summary and details, when known. */
export function prQueryKeys(scope: PrQueryScope | null): {
  summaryKey: QueryKey | null
  detailsKey: QueryKey | null
} {
  const hostId = scope?.host.hostId ?? ''
  return {
    summaryKey: scope?.branchInput
      ? hostQueryKey(hostId, prBranchReviewQuery.family, scope.target, scope.branchInput)
      : null,
    detailsKey:
      scope?.provider === 'gitlab'
        ? scope.gitlabDetailsInput
          ? hostQueryKey(
              hostId,
              gitlabMrDetailsQuery.family,
              scope.target,
              scope.gitlabDetailsInput
            )
          : null
        : scope?.detailsInput
          ? hostQueryKey(hostId, prDetailsQuery.family, scope.target, scope.detailsInput)
          : null
  }
}
