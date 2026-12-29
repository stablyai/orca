import { readCurrentReviewHead } from '../../../source-control/review-current-head'
import { shouldHideMergedImplicitReview } from '../../../source-control/branch-review-selection'
import type {
  GitHubRepositoryIdentity as GitHubOwnerRepo,
  GitHubRepositoryIdentity as OwnerRepo
} from '../../../../shared/github/repositories/repository-identity'
import type {
  GitHubPRMergeMethodSettings,
  GitHubPRStack,
  PRMergeableState,
  PRReviewDecision
} from '../../../../shared/github/pull-requests/pull-request-types'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'

import type { GitAdmissionTier } from '../../../../shared/rpc-contract/source-control/git-admission-tier-params'
import type { HostedReviewExecutionOptions } from '../../../source-control/hosted-review-git-options'
import { mapPRState } from '../../api/github-read-response'
import type { MergedReviewCommitMembership as MergedPRCommitMembership } from '../../../source-control/merged-review-membership-memo'
import {
  normalizePRMergeable,
  normalizeReviewDecision,
  isAutoMergeEnabled
} from './../map/work-item-field-coercion'
import { ownerRepoFromPullRequestUrl, sameOwnerRepo } from '../github-exec-scope'
import { githubRepositoryWebHost } from '../../repositories/github-repository-host'
export type PullRequestLookupData = {
  id?: string
  number: number
  title: string
  state: string
  url: string
  statusCheckRollup: unknown[]
  checksUnavailable?: boolean
  updatedAt: string
  isDraft?: boolean
  mergeable: string
  reviewDecision?: PRReviewDecision | null
  autoMergeRequest?: unknown
  autoMergeEnabled?: boolean
  autoMergeAllowed?: boolean | null
  mergeQueueRequired?: boolean | null
  inMergeQueue?: boolean
  viewerCanMerge?: boolean | null
  mergeMethodSettings?: GitHubPRMergeMethodSettings
  mergeStateStatus?: string | null
  baseRefName?: string
  headRefName?: string
  baseRefOid?: string
  headRefOid?: string
  isCrossRepository?: boolean
  headRepositoryOwner?: { login?: string } | null
  headRepository?: { name?: string } | null
  headSshUrl?: string
  headDefaultBranchName?: string
  stack?: GitHubPRStack
  stackMetadataChecked?: boolean
}

export type PullRequestLookupPolicy = {
  accepts: (data: PullRequestLookupData, prRepo: OwnerRepo | null) => Promise<boolean>
  isRejected: (prRepo: OwnerRepo, number: number) => boolean
  /** Records a PR refused outside `accepts`, so a remembered number cannot bring it back. */
  reject: (data: PullRequestLookupData, prRepo: OwnerRepo) => void
  rejectedPRUrls: ReadonlySet<string>
}

export type RestPullRequest = {
  node_id?: string
  number: number
  title: string
  state: string
  html_url?: string
  url?: string
  updated_at?: string
  draft?: boolean
  merged_at?: string | null
  mergeable?: boolean | null
  mergeable_state?: string | null
  auto_merge?: unknown
  base?: { ref?: string; sha?: string }
  head?: {
    ref?: string
    sha?: string
    repo?: {
      name?: string
      owner?: { login?: string }
      default_branch?: string
      ssh_url?: string
    } | null
    user?: { login?: string }
  }
  stack?: {
    number?: number
    position?: number
    size?: number
    base?: { ref?: string; sha?: string }
  } | null
}

export const PR_LOOKUP_JSON_FIELDS =
  'number,title,state,url,updatedAt,isDraft,mergeable,reviewDecision,mergeStateStatus,autoMergeRequest,baseRefName,headRefName,baseRefOid,headRefOid,headRepositoryOwner,headRepository,isCrossRepository'

export const PR_BRANCH_LIST_JSON_FIELDS =
  'number,title,state,url,updatedAt,isDraft,mergeable,baseRefName,headRefName,baseRefOid,headRefOid,headRepositoryOwner,headRepository,isCrossRepository'

export type GitHubPRBranchLookupOptions = HostedReviewExecutionOptions & {
  resetQuietBackoff?: boolean
  userRefresh?: boolean
  /** CI watches need provider status, without local conflict or stack enrichment. */
  includeDerivedData?: boolean
  acceptMergedFallbackPR?: boolean
  // Supply the actual worktree head without probing a different main-repo checkout.
  currentHeadOid?: string | null
  /** Bounds check pagination for CI-line watch reads only; absent reads every page. */
  checkPageLimit?: number
  /** A CI-line watch's own PR repository: lookups read only it, never another remote by number. */
  exactRepository?: GitHubOwnerRepo
  /** Saved URL of the linked PR; its repository is read even when no git remote names it. */
  linkedPRUrl?: string
}

export function mapRestPRMergeable(pr: RestPullRequest): PRMergeableState {
  const mergeableState = pr.mergeable_state?.toLowerCase()
  if (mergeableState === 'dirty') {
    return 'CONFLICTING'
  }
  if (mergeableState === 'clean' || pr.mergeable === true) {
    return 'MERGEABLE'
  }
  return 'UNKNOWN'
}

export function derivePullRequestMergeable(data: PullRequestLookupData): PRMergeableState {
  const mergeable = normalizePRMergeable(data.mergeable)
  if (mergeable === 'CONFLICTING' || data.mergeStateStatus === 'DIRTY') {
    return 'CONFLICTING'
  }
  return mergeable ?? 'UNKNOWN'
}

export function mapRestPullRequest(pr: RestPullRequest): PullRequestLookupData {
  const stack =
    typeof pr.stack?.number === 'number' &&
    typeof pr.stack.position === 'number' &&
    typeof pr.stack.size === 'number' &&
    typeof pr.stack.base?.ref === 'string'
      ? {
          number: pr.stack.number,
          position: pr.stack.position,
          size: pr.stack.size,
          baseRefName: pr.stack.base.ref,
          ...(typeof pr.stack.base.sha === 'string' ? { baseSha: pr.stack.base.sha } : {})
        }
      : undefined
  return {
    ...(typeof pr.node_id === 'string' && pr.node_id ? { id: pr.node_id } : {}),
    number: pr.number,
    title: pr.title,
    state: pr.merged_at ? 'MERGED' : pr.state,
    url: pr.html_url ?? pr.url ?? '',
    statusCheckRollup: [],
    checksUnavailable: true,
    updatedAt: pr.updated_at ?? '',
    isDraft: pr.draft,
    mergeable: mapRestPRMergeable(pr),
    ...(pr.mergeable_state !== undefined
      ? { mergeStateStatus: pr.mergeable_state?.toUpperCase() ?? null }
      : {}),
    ...('auto_merge' in pr ? { autoMergeRequest: pr.auto_merge } : {}),
    baseRefName: pr.base?.ref,
    headRefName: pr.head?.ref,
    baseRefOid: pr.base?.sha,
    headRefOid: pr.head?.sha,
    headRepositoryOwner: pr.head?.repo?.owner ?? pr.head?.user,
    headRepository: pr.head?.repo,
    // Keep the published clone address when an exact PR read replaces the repository summary.
    ...(typeof pr.head?.repo?.ssh_url === 'string' ? { headSshUrl: pr.head.repo.ssh_url } : {}),
    headDefaultBranchName: pr.head?.repo?.default_branch,
    stackMetadataChecked: true,
    ...(stack ? { stack } : {})
  }
}

export function pullRequestHeadRepository(
  data: PullRequestLookupData,
  prRepo: OwnerRepo | null
): OwnerRepo | null {
  const owner = data.headRepositoryOwner?.login?.trim()
  const repo = data.headRepository?.name?.trim()
  return owner && repo ? { owner, repo, ...(prRepo?.host ? { host: prRepo.host } : {}) } : null
}

export function pullRequestMatchesHeadRepository(
  data: PullRequestLookupData,
  prRepo: OwnerRepo | null,
  expectedHeadRepo: OwnerRepo | null
): boolean {
  const actualHeadRepo = pullRequestHeadRepository(data, prRepo)
  // A renamed repository still answers at its old remote URL; its own PRs report the new name.
  if (sameOwnerRepo(expectedHeadRepo, prRepo) && isSameRepositoryPullRequest(data, prRepo)) {
    return true
  }
  const owner = data.headRepositoryOwner?.login?.trim().toLowerCase()
  const baseRepo = ownerRepoFromPullRequestUrl(data.url)
  const isCrossRepository =
    data.isCrossRepository ??
    (actualHeadRepo && baseRepo
      ? !sameOwnerRepo(actualHeadRepo, baseRepo)
      : owner && baseRepo && owner !== baseRepo.owner.toLowerCase()
        ? true
        : undefined)
  if (!expectedHeadRepo) {
    return isCrossRepository !== true
  }
  const actualHostRepo = prRepo ?? baseRepo
  if (
    (actualHostRepo &&
      githubRepositoryWebHost(actualHostRepo).toLowerCase() !==
        githubRepositoryWebHost(expectedHeadRepo).toLowerCase()) ||
    (owner && owner !== expectedHeadRepo.owner.toLowerCase())
  ) {
    return false
  }
  return actualHeadRepo
    ? sameOwnerRepo(actualHeadRepo, expectedHeadRepo)
    : isCrossRepository !== true || Boolean(owner)
}

// Canonical PR URLs name the current base repository even when remote URLs are stale.
export function isSameRepositoryPullRequest(
  data: PullRequestLookupData,
  prRepo: OwnerRepo | null
): boolean {
  return sameOwnerRepo(
    pullRequestHeadRepository(data, prRepo),
    ownerRepoFromPullRequestUrl(data.url)
  )
}

export function isMergedImplicitPR(
  data: PullRequestLookupData,
  linkedPRNumber?: number | null
): boolean {
  // Historical merged branch matches alone do not establish current review context.
  return typeof linkedPRNumber !== 'number' && mapPRState(data.state, data.isDraft) === 'merged'
}

/** With a repository unread, the remembered PR may still be open there. */
export function isSettledPROtherThanRemembered(
  data: PullRequestLookupData,
  rememberedPRNumber?: number | null
): boolean {
  return (
    typeof rememberedPRNumber === 'number' &&
    data.number !== rememberedPRNumber &&
    mapPRState(data.state) !== 'open'
  )
}

export function shouldHideMergedImplicitPR(
  data: PullRequestLookupData | null,
  linkedPRNumber: number | null | undefined,
  currentHeadOid: string | null
): boolean {
  return data
    ? shouldHideMergedImplicitReview(
        mapPRState(data.state, data.isDraft),
        linkedPRNumber,
        data.headRefOid,
        currentHeadOid
      )
    : false
}

export async function linkedMergedPRDivergedHeadOid(
  data: PullRequestLookupData | null,
  linkedPRNumber: number | null | undefined,
  currentHeadOid: string | null,
  containsHead: (data: PullRequestLookupData, headOid: string) => Promise<MergedPRCommitMembership>
): Promise<string | null> {
  if (
    typeof linkedPRNumber !== 'number' ||
    !data ||
    mapPRState(data.state, data.isDraft) !== 'merged' ||
    currentHeadOid === null ||
    data.headRefOid === currentHeadOid
  ) {
    return null
  }
  return (await containsHead(data, currentHeadOid)) === 'not-contained' ? currentHeadOid : null
}

export function normalizePullRequestLookupData(data: PullRequestLookupData): PullRequestLookupData {
  return {
    ...data,
    reviewDecision:
      data.reviewDecision !== undefined ? normalizeReviewDecision(data.reviewDecision) : undefined,
    autoMergeEnabled:
      data.autoMergeEnabled ??
      ('autoMergeRequest' in data ? isAutoMergeEnabled(data.autoMergeRequest) : undefined)
  }
}

export async function getCurrentHeadOid(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: { wslDistro?: string; admissionTier?: GitAdmissionTier } = {}
): Promise<string | null> {
  return readCurrentReviewHead(repoPath, connectionId, localGitOptions, gitExecFileAsync)
}
