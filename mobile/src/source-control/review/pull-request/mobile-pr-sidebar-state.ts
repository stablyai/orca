import {
  resolveGitHubWorkItemTarget,
  githubWorkItemTargetKey
} from '../../../../../src/shared/github/work-items/work-item-target'
import type { PRCheckDetail } from '../../../../../src/shared/github/checks/check-types'
import type { PRInfo } from '../../../../../src/shared/github/pull-requests/pull-request-types'
import type { GitPushTarget } from '../../../../../src/shared/worktree/types'
import type { GitHubWorkItemDetails } from '../../../../../src/shared/github/work-items/work-item-types'
import type {
  GitLabAssignableUser,
  GitLabMRApprovalState,
  GitLabProjectRef
} from '../../../../../src/shared/gitlab/gitlab-types'
import type { HostedReviewInfo } from '../../../../../src/shared/source-control/hosted-review/hosted-review-contracts'
import type { GitHubPrReadOutcome } from '../github-operations/github-pr-rpc'
import type { GitHubPrForBranchRead } from '../pr-for-branch-revalidation'
import type { HostReadIntent } from '../../../query/host-read-intent'
import { isGitHubPRSuppressed } from '../../../../../src/shared/worktree/hosted-review/github-pr-suppression'
import {
  prBranchFallbackNeedsHint,
  resolvePRBranchFallback,
  shouldAcceptMergedFallbackPR
} from '../../../../../src/shared/github/pull-requests/refresh/pr-branch-fallback-rule'
import {
  shouldApplyBranchMismatchedLinkedPRClear,
  shouldApplyDivergedLinkedPRClear,
  shouldClearBranchMismatchedLinkedOpenPR,
  shouldClearDivergedLinkedMergedPR
} from '../../../../../src/shared/github/pull-requests/refresh/linked-pr-staleness'
import type { MobileWorktreeSummary } from '../../branches/mobile-worktree-metadata-operations'
import type { WorktreeGitHubPRLink } from '../creation/mobile-pr-link'
import type { Translate } from '../../../i18n/mobile-i18n'
import { gitlabResourceKey, loadGitLabBranchReview } from './mobile-gitlab-mr-adapter'

export type PrSidebarProvider = 'github' | 'gitlab'

export type PrSidebarData = {
  provider?: PrSidebarProvider
  pr: PRInfo
  details: GitHubWorkItemDetails | null
  checks: PRCheckDetail[]
  // Contain check failures so the remaining PR controls still render.
  checksError: string | null
  // Source Control gates pushes on the review's own push target, as desktop does.
  pushTarget: GitPushTarget | null
  linkedReviewNumber?: number | null
  gitlabProject?: GitLabProjectRef | null
  gitlabApprovalState?: GitLabMRApprovalState | null
  gitlabReviewers?: GitLabAssignableUser[] | null
}

// Separate permanent auth/permission failures from transient errors to avoid endless revert/retry loops.
export type PrSidebarState =
  | { kind: 'hidden' }
  | { kind: 'loading' }
  // refreshFailed: a current PR read failed while this accepted result stayed on screen.
  | { kind: 'ready'; data: PrSidebarData; refreshFailed?: true }
  | { kind: 'none'; refreshFailed?: true }
  | { kind: 'error'; message: string }
  | { kind: 'blocked'; message: string }

// The wire shares an error-string shape; classify permanent failures before offering retry.
const PERMANENT_FAILURE_PATTERN =
  /\b(not connected|no github|no gitlab|unauthenticated|not authenticated|gh auth|glab auth|auth login|permission|forbidden|insufficient|401|403|404)\b/i

export function classifyPrSidebarFailure(message: string): 'blocked' | 'error' {
  return PERMANENT_FAILURE_PATTERN.test(message) ? 'blocked' : 'error'
}

export type PrSidebarLoadDeps = {
  fetchForBranch: (
    worktreeId: string,
    args: {
      branch: string
      linkedGitHubPR?: number | null
      linkedGitLabMR?: number | null
      currentHeadOid?: string | null
      force?: boolean
      userRefresh?: boolean
    }
  ) => Promise<GitHubPrReadOutcome<HostedReviewInfo | null>>
  fetchWorktreeGitHubPRLink: (worktreeId: string) => Promise<WorktreeGitHubPRLink>
  clearWorktreeReviewLink: (
    worktreeId: string,
    shouldApply: (worktree: MobileWorktreeSummary) => boolean
  ) => Promise<void>
  fetchPRForBranch: (
    worktreeId: string,
    args: {
      branch: string
      linkedPRNumber?: number | null
      fallbackPRNumber?: number | null
      acceptMergedFallbackPR?: boolean
      currentHeadOid?: string | null
      refresh?: boolean
      intent?: HostReadIntent
    }
  ) => Promise<GitHubPrForBranchRead>
}

// The guard desktop applies before persisting the clear, or null when the link still holds.
function resolveStaleLink(
  pr: PRInfo | null,
  link: WorktreeGitHubPRLink,
  branch: string,
  requestHeadOid: string | null
): ((worktree: MobileWorktreeSummary) => boolean) | null {
  const linkedPRNumber = link.linkedPR
  if (linkedPRNumber === null) {
    return null
  }
  if (shouldClearDivergedLinkedMergedPR({ pr, linkedPRNumber, requestHeadOid })) {
    return (worktree) =>
      shouldApplyDivergedLinkedPRClear({ worktree, linkedPRNumber, branch, requestHeadOid })
  }
  const pushTargetBranch = link.pushTarget?.branchName ?? null
  if (
    shouldClearBranchMismatchedLinkedOpenPR({
      pr,
      linkedPRNumber,
      branch,
      requestHeadOid,
      pushTargetBranch
    })
  ) {
    return (worktree) =>
      shouldApplyBranchMismatchedLinkedPRClear({ worktree, linkedPRNumber, branch, requestHeadOid })
  }
  return null
}

/** The hosted-review hint a branch lookup fell back to, kept so a branch with no PR isn't asked twice per read. */
export type PrBranchHint = { number: number | null; readAt: number }

/** The branch's GitHub review: its PR and the workspace's push target, or none. `retryAfterMs`:
 *  the host is still revalidating this answer, so the screen reads again that soon. */
export type PrBranchReview =
  // linkedPRNumber: the link the PR was read with, so a later link change drops it as a fallback.
  (
    | {
        kind: 'found'
        provider?: PrSidebarProvider
        pr: PRInfo
        gitlabProject?: GitLabProjectRef | null
        pushTarget: GitPushTarget | null
        linkedPRNumber: number | null
      }
    | { kind: 'none'; hint?: PrBranchHint }
  ) & { retryAfterMs?: number }

// The host re-reads a selected branch's hosted review once a minute, so a younger hint is still its answer.
const BRANCH_HINT_STALE_MS = 60_000

function keptHint(previous: PrBranchReview | undefined): PrBranchHint | null {
  const hint = previous?.kind === 'none' ? previous.hint : undefined
  return hint && Date.now() - hint.readAt < BRANCH_HINT_STALE_MS ? hint : null
}

// Parallel link resolution also retains closed/merged reviews. A failed read throws its message, classified when shown.
// Like desktop, the last PR result is the lookup's fallback, so the hint is read only for a branch with none.
export async function loadPrBranchReview(
  deps: PrSidebarLoadDeps,
  args: {
    worktreeId: string
    branch: string
    provider?: PrSidebarProvider
    headSha?: string | null
    refresh?: boolean
    intent?: HostReadIntent
    previous?: PrBranchReview
  }
): Promise<PrBranchReview> {
  if (args.provider === 'gitlab') {
    return loadGitLabBranchReview(deps, args)
  }
  const previousRead = args.previous?.kind === 'found' ? args.previous : null
  // Desktop drops its last PR when the workspace's link changes; a result read under another link is no fallback.
  const fallbackPR = (linkedPRNumber: number | null) =>
    previousRead && previousRead.linkedPRNumber === linkedPRNumber ? previousRead.pr : null
  const kept = keptHint(args.previous)
  // A failed hint read is no hint, and is not kept.
  let hintRead: Promise<PrBranchHint | null> | undefined
  const readHint = () =>
    (hintRead ??= kept
      ? Promise.resolve(kept)
      : deps.fetchForBranch(args.worktreeId, { branch: args.branch }).then((outcome) =>
          outcome.ok
            ? {
                number: outcome.result?.provider === 'github' ? outcome.result.number : null,
                readAt: Date.now()
              }
            : null
        ))
  // The link isn't known yet: with no PR read before, start the hint alongside it (a linked PR wastes it);
  // a link that changed since the last read waits for the hint instead.
  const [link] = await Promise.all([
    deps.fetchWorktreeGitHubPRLink(args.worktreeId),
    prBranchFallbackNeedsHint({ linkedPRNumber: null, cachedPR: previousRead }) ? readHint() : null
  ])

  const requestHeadOid = args.headSha ?? null
  // Same as desktop: the explicit link wins; the last PR result, else the branch's review, is only a fallback.
  const fetchPR = async (linkedPRNumber: number | null, cachedPR: PRInfo | null) => {
    const fallback = resolvePRBranchFallback({
      linkedPRNumber,
      cachedPR,
      hintPRNumber: prBranchFallbackNeedsHint({ linkedPRNumber, cachedPR })
        ? ((await readHint())?.number ?? null)
        : null,
      currentHeadOid: requestHeadOid
    })
    return deps.fetchPRForBranch(args.worktreeId, {
      branch: args.branch,
      linkedPRNumber,
      fallbackPRNumber: fallback.fallbackPRNumber,
      ...(shouldAcceptMergedFallbackPR({ linkedPRNumber, ...fallback })
        ? { acceptMergedFallbackPR: true }
        : {}),
      currentHeadOid: requestHeadOid,
      ...(args.refresh ? { refresh: true } : {}),
      // Only a revalidation of an answer already shown may be told to wait.
      ...(args.intent === 'background' && !args.previous ? {} : { intent: args.intent })
    })
  }
  let linkedPR = link.linkedPR
  // The host kept no answer for this read: what is shown stays while the current link and
  // suppression would still show it, never a PR this read unlinked.
  const unanswered = (outcome: GitHubPrForBranchRead, unlinked: number | null = null) => {
    const shown = args.previous
    if (!outcome.ok || !outcome.revalidationOnly || !shown) {
      return null
    }
    const context = { linkedPR, suppressedGitHubPR: link.suppressedGitHubPR }
    return shown.kind === 'found' &&
      (shown.linkedPRNumber !== linkedPR ||
        shown.pr.number === unlinked ||
        isGitHubPRSuppressed(context, shown.pr.number))
      ? null
      : { ...shown, retryAfterMs: outcome.retryAfterMs }
  }
  let prOutcome = await fetchPR(linkedPR, fallbackPR(linkedPR))
  const unchanged = unanswered(prOutcome)
  if (unchanged) {
    return unchanged
  }
  const staleLink = prOutcome.ok
    ? resolveStaleLink(prOutcome.result, link, args.branch, requestHeadOid)
    : null
  // Desktop drops a link the branch has moved past, then resolves by branch with only the hint.
  if (staleLink) {
    linkedPR = null
    // The refetch sends no link, so it need not wait for the clear to land.
    ;[, prOutcome] = await Promise.all([
      deps.clearWorktreeReviewLink(args.worktreeId, staleLink),
      fetchPR(null, null)
    ])
    const relinked = unanswered(prOutcome, link.linkedPR)
    if (relinked) {
      return relinked
    }
  }
  if (!prOutcome.ok) {
    throw new Error(prOutcome.error)
  }
  if (
    !prOutcome.result ||
    isGitHubPRSuppressed(
      { linkedPR, suppressedGitHubPR: link.suppressedGitHubPR },
      prOutcome.result.number
    )
  ) {
    const hint = await hintRead
    return {
      kind: 'none',
      ...(hint ? { hint } : {}),
      ...(prOutcome.retryAfterMs === undefined ? {} : { retryAfterMs: prOutcome.retryAfterMs })
    }
  }
  return {
    kind: 'found',
    provider: 'github',
    pr: prOutcome.result,
    pushTarget: link.pushTarget,
    linkedPRNumber: linkedPR,
    ...(prOutcome.retryAfterMs === undefined ? {} : { retryAfterMs: prOutcome.retryAfterMs })
  }
}

export function prSidebarFailureState(
  error: unknown,
  t: Translate
): { kind: 'error'; message: string } | { kind: 'blocked'; message: string } {
  if (!(error instanceof Error)) {
    return {
      kind: 'error',
      message: t('session.prSidebarState.loadFailed', 'Unable to load pull request')
    }
  }
  return { kind: classifyPrSidebarFailure(error.message), message: error.message }
}

export function emptyPrSidebarDetails(pr: PRInfo): GitHubWorkItemDetails {
  return {
    item: {
      id: `pr-${pr.number}`,
      type: 'pr',
      number: pr.number,
      title: pr.title,
      state: pr.state,
      url: pr.url,
      labels: [],
      updatedAt: pr.updatedAt,
      author: null
    },
    body: '',
    comments: []
  }
}

export function isPrSidebarDetailsPlaceholder(details: GitHubWorkItemDetails): boolean {
  return details.item.id === `pr-${details.item.number}`
}

// Retry synthetic failed-fetch placeholders, but never refetch a real empty body as though it were missing.
export function prSidebarDetailsNeedFetch(
  details: GitHubWorkItemDetails | null | undefined
): boolean {
  return details == null || isPrSidebarDetailsPlaceholder(details)
}

export function prSidebarResourceKey(
  pr: PRInfo,
  provider: PrSidebarProvider = 'github',
  gitlabProject?: GitLabProjectRef | null
): string {
  if (provider === 'gitlab') {
    return gitlabResourceKey(pr.number, gitlabProject, pr.url)
  }
  const target = resolveGitHubWorkItemTarget({ ...pr, type: 'pr' })
  return target ? githubWorkItemTargetKey(target) : pr.url
}
