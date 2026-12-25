import type { GitHubRepositoryIdentity as OwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import { githubRepoIdentityKey } from '../../../../shared/github/repositories/repository-identity-key'
import {
  getRemoteHeadBranchName,
  getRepoDefaultBranchName,
  shouldHideNonOpenReviewOnDefaultBranch
} from '../../../source-control/repo-default-branch'
import { mapPRState } from '../../api/github-read-response'
import {
  closedPRExcludesHead,
  type MergedPRHeadRelationship
} from '../../pull-requests/refresh/merged-pr-commit-membership'
import {
  type GhExecOptions,
  type HostedReviewLocalGitOptions,
  ownerRepoFromPullRequestUrl
} from './../github-exec-scope'

import type { BranchHead } from './branch-review-heads'
import type { CheckedOutPR } from './checked-out-pull-request'
import {
  pullRequestHeadRepository,
  pullRequestMatchesHeadRepository,
  shouldHideMergedImplicitPR,
  type GitHubPRBranchLookupOptions,
  type PullRequestLookupData,
  type PullRequestLookupPolicy
} from './pull-request-lookup-data'
import { getRestPRByNumber } from './pr-number-lookup'

export type ImplicitDefaultBranchPRContext = {
  originHeadRepo: OwnerRepo | null
  /** Heads beyond origin's same-named branch: the tracked upstream, then the configured push head. */
  secondaryHeads: BranchHead[]
  branchName: string
  /** Set when the branch records a checked-out PR: only a PR whose commits it holds may be shown. */
  checkedOut?: CheckedOutPR | null
  linkedPRNumber?: number | null
  repoPath: string
  connectionId?: string | null
  localGitOptions: HostedReviewLocalGitOptions
  ghOptions: GhExecOptions
}

export async function shouldHideSettledBranchPR(input: {
  context: ImplicitDefaultBranchPRContext
  data: PullRequestLookupData
  dataRepo: OwnerRepo | null
  explicitCurrentHeadOid: string | null
  fallbackPRNumber?: number | null
  mergedBranchLookupNumber: number | null
  options: Pick<GitHubPRBranchLookupOptions, 'acceptMergedFallbackPR' | 'userRefresh'>
  mergedPRHeadRelationship: (
    data: PullRequestLookupData,
    dataRepo: OwnerRepo | null,
    headOid: string
  ) => Promise<MergedPRHeadRelationship>
  hideMergedImplicitPR: (
    data: PullRequestLookupData,
    dataRepo: OwnerRepo | null
  ) => Promise<boolean>
}): Promise<boolean> {
  const {
    context,
    data,
    dataRepo,
    explicitCurrentHeadOid,
    fallbackPRNumber,
    mergedBranchLookupNumber
  } = input
  const fallbackConfirmedMergedBranch =
    typeof fallbackPRNumber === 'number' &&
    mergedBranchLookupNumber === fallbackPRNumber &&
    data.number === fallbackPRNumber
  const explicitHeadHidesMergedImplicitPR =
    explicitCurrentHeadOid !== null &&
    shouldHideMergedImplicitPR(data, context.linkedPRNumber, explicitCurrentHeadOid) &&
    !['contained', 'associated'].includes(
      await input.mergedPRHeadRelationship(data, dataRepo, explicitCurrentHeadOid)
    )
  // Fallback preservation already checked head identity; repeating lazy-HEAD checks could hide valid deleted heads.
  const shouldPreserveMergedFallback =
    !explicitHeadHidesMergedImplicitPR &&
    (fallbackConfirmedMergedBranch || input.options.acceptMergedFallbackPR === true)
  // Refresh caller-preserved fallbacks after external merges or head-branch deletion.
  if ((await input.hideMergedImplicitPR(data, dataRepo)) && !shouldPreserveMergedFallback) {
    return true
  }
  // Default-branch non-open matches stay hidden even at merged HEAD; exact linked lookups remain exempt.
  const state = mapPRState(data.state, data.isDraft)
  if (
    await shouldHideNonOpenReviewOnDefaultBranch({
      state,
      reviewNumber: data.number,
      linkedReviewNumber: context.linkedPRNumber,
      branchName: context.branchName,
      repoPath: context.repoPath,
      connectionId: context.connectionId,
      localGitOptions: context.localGitOptions
    })
  ) {
    return true
  }
  // A branch that moved past a closed PR needs a new one, as with GitLab's closed MRs.
  return (
    state === 'closed' &&
    typeof context.linkedPRNumber !== 'number' &&
    dataRepo !== null &&
    data.headRefOid !== undefined &&
    explicitCurrentHeadOid !== null &&
    data.headRefOid !== explicitCurrentHeadOid &&
    (await closedPRExcludesHead({
      ownerRepo: dataRepo,
      prNumber: data.number,
      prHeadOid: data.headRefOid,
      headOid: explicitCurrentHeadOid,
      ghOptions: context.ghOptions,
      userRefresh: input.options.userRefresh
    }))
  )
}

export function createImplicitDefaultBranchPRPolicy(
  context: ImplicitDefaultBranchPRContext
): PullRequestLookupPolicy {
  type Rejection = { data: PullRequestLookupData; prRepo: OwnerRepo; notHeld?: boolean }
  const rejected = new Map<string, Rejection>()
  // Tracking can identify a fork after branch discovery rejected it without head evidence.
  const remainsRejected = ({ data, prRepo, notHeld }: Rejection): boolean =>
    notHeld === true ||
    data.headRefName !== context.branchName ||
    isForeignSameNamedHead(context, data, prRepo)
  const reject = (data: PullRequestLookupData, prRepo: OwnerRepo | null, notHeld: boolean) => {
    const rejectedRepo = prRepo ?? ownerRepoFromPullRequestUrl(data.url)
    if (rejectedRepo) {
      rejected.set(`${githubRepoIdentityKey(rejectedRepo)}#${data.number}`, {
        data,
        prRepo: rejectedRepo,
        notHeld
      })
    }
  }
  return {
    get rejectedPRUrls() {
      return new Set(
        [...rejected.values()]
          .filter(remainsRejected)
          .map(({ data }) => data.url)
          .filter(Boolean)
      )
    },
    reject: (data, prRepo) => reject(data, prRepo, true),
    async accepts(data, prRepo) {
      const notHeld = context.checkedOut != null && !(await context.checkedOut.locate(data))
      const hidden =
        notHeld ||
        isForeignSameNamedHead(context, data, prRepo) ||
        (await shouldHideImplicitDefaultBranchPR({ ...context, data, prRepo }))
      if (hidden) {
        reject(data, prRepo, notHeld)
      }
      return !hidden
    },
    isRejected(prRepo, number) {
      const entry = rejected.get(`${githubRepoIdentityKey(prRepo)}#${number}`)
      return Boolean(entry && remainsRejected(entry))
    }
  }
}

// Cached numbers must not revive a foreign head rejected by branch discovery.
function isForeignSameNamedHead(
  context: ImplicitDefaultBranchPRContext,
  data: PullRequestLookupData,
  prRepo: OwnerRepo | null
): boolean {
  const expectedHeads = [
    context.originHeadRepo,
    ...context.secondaryHeads
      .filter((head) => !head.configuredPush || head.branch.branchName === data.headRefName)
      .map((head) => head.headRepo)
  ].filter((head) => head != null)
  if (data.headRefName !== context.branchName) {
    return false
  }
  return (expectedHeads.length > 0 ? expectedHeads : [null]).every(
    (head) => !pullRequestMatchesHeadRepository(data, prRepo, head)
  )
}

async function shouldHideImplicitDefaultBranchPR(
  input: ImplicitDefaultBranchPRContext & { data: PullRequestLookupData; prRepo: OwnerRepo | null }
): Promise<boolean> {
  const { data, branchName, prRepo } = input
  if (
    !branchName ||
    !data.headRefName ||
    data.headRefName === branchName ||
    typeof input.linkedPRNumber === 'number'
  ) {
    return false
  }
  const headRepo = pullRequestHeadRepository(data, prRepo)
  // Fork heads are real review branches even when their name is a default branch elsewhere.
  if (!headRepo || !prRepo || githubRepoIdentityKey(headRepo) !== githubRepoIdentityKey(prRepo)) {
    return false
  }
  if (data.headDefaultBranchName) {
    return data.headRefName === data.headDefaultBranchName
  }
  const headRepoKey = githubRepoIdentityKey(headRepo)
  const remoteName =
    input.secondaryHeads.find(
      (head) => !head.configuredPush && githubRepoIdentityKey(head.headRepo) === headRepoKey
    )?.branch.remoteName ??
    (input.originHeadRepo && githubRepoIdentityKey(input.originHeadRepo) === headRepoKey
      ? 'origin'
      : null)
  if (!remoteName) {
    try {
      // Removed tracking can leave a cached integration PR without a matching remote.
      const metadata = await getRestPRByNumber(prRepo, data.number, input.ghOptions)
      const metadataHeadRepo = pullRequestHeadRepository(metadata, prRepo)
      return (
        metadataHeadRepo !== null &&
        githubRepoIdentityKey(metadataHeadRepo) === headRepoKey &&
        metadata.headRefName === data.headRefName &&
        metadata.headDefaultBranchName === data.headRefName
      )
    } catch {
      return false
    }
  }
  // An unknown upstream HEAD cannot borrow a different repository's origin default.
  const defaultBranchName =
    remoteName === 'origin'
      ? await getRepoDefaultBranchName(input.repoPath, input.connectionId, input.localGitOptions)
      : await getRemoteHeadBranchName(
          input.repoPath,
          remoteName,
          input.connectionId,
          input.localGitOptions
        )
  return defaultBranchName !== null && data.headRefName === defaultBranchName
}
