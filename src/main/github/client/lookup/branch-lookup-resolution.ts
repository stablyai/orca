import type { PRRefreshOutcome } from '#shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { ghRepoExecOptions } from '../../repositories/github-repository-identity'
import { resolveGitHubApiRepositoryCandidates } from '../../repositories/github-api-repository'
import { hasNoResolvableLocalGitRemotes } from '../../repositories/local-git-remote-availability'
import { exactRepositoryCandidates, linkedPRUrlRepository } from '../pull-request-lookup-candidates'
import {
  ownerRepoFromPullRequestUrl,
  type HostedReviewLocalGitOptions
} from './../github-exec-scope'
import {
  isSettledPROtherThanRemembered,
  pullRequestHeadRepository,
  linkedMergedPRDivergedHeadOid,
  type GitHubPRBranchLookupOptions
} from './pull-request-lookup-data'
import { findLinkedPR, findPROfBranch, findRememberedPR, NOTHING_FOUND } from './branch-pr-search'
import { createMergedPRHeadCheck } from './merged-pr-head-check'
import { derivePRRefreshData } from './branch-lookup-derived-data'
import {
  assemblePRRefreshFoundOutcome,
  assemblePRRefreshWithoutPROutcome
} from './pr-refresh-outcome-assembly'
import {
  createImplicitDefaultBranchPRPolicy,
  shouldHideSettledBranchPR,
  type ImplicitDefaultBranchPRContext
} from './implicit-default-branch-pr'

export async function resolvePRForBranchOutcome(input: {
  repoPath: string
  branchName: string
  linkedPRNumber?: number | null
  connectionId?: string | null
  fallbackPRNumber?: number | null
  options: GitHubPRBranchLookupOptions
  localGitOptions: HostedReviewLocalGitOptions
  ghOptions: ReturnType<typeof ghRepoExecOptions>
  executionScope: string
}): Promise<PRRefreshOutcome> {
  const {
    repoPath,
    branchName,
    linkedPRNumber,
    connectionId,
    fallbackPRNumber,
    options,
    localGitOptions,
    ghOptions,
    executionScope
  } = input
  const resolved = await resolveGitHubApiRepositoryCandidates(
    repoPath,
    connectionId,
    localGitOptions
  )
  const { headRepo } = resolved
  const candidates = exactRepositoryCandidates(
    resolved.candidates,
    options.exactRepository ??
      (await linkedPRUrlRepository(
        repoPath,
        options.linkedPRUrl,
        linkedPRNumber,
        connectionId,
        localGitOptions
      ))
  )
  const reads = { checkPageLimit: options.checkPageLimit, userRefresh: options.userRefresh }
  // Without local cwd, unresolved connection-backed lookups could follow ambient GH_REPO/GH_HOST.
  if (
    candidates.length === 0 &&
    (connectionId ||
      (await hasNoResolvableLocalGitRemotes(repoPath, connectionId, localGitOptions)))
  ) {
    return { kind: 'no-pr', fetchedAt: Date.now() }
  }
  const context: ImplicitDefaultBranchPRContext = {
    originHeadRepo: headRepo,
    secondaryHeads: [],
    branchName,
    linkedPRNumber,
    repoPath,
    connectionId,
    localGitOptions,
    ghOptions
  }
  const policy = createImplicitDefaultBranchPRPolicy(context)
  const lookup = { candidates, ghOptions, executionScope, reads }
  const explicitCurrentHeadOid =
    (typeof options.currentHeadOid === 'string' && options.currentHeadOid.trim()) || null
  const mergedHeadCheck = createMergedPRHeadCheck(context, explicitCurrentHeadOid)

  const search =
    typeof linkedPRNumber === 'number'
      ? await findLinkedPR(linkedPRNumber, lookup, headRepo)
      : branchName
        ? await findPROfBranch(context, { ...lookup, policy }, options)
        : NOTHING_FOUND
  const hidden =
    search.found && (await mergedHeadCheck.hidesMergedPR(search.found.data, search.found.dataRepo))
      ? search.found
      : null
  let found = hidden ? null : search.found
  if (!found && typeof linkedPRNumber !== 'number' && typeof fallbackPRNumber === 'number') {
    found = await findRememberedPR(fallbackPRNumber, context, { ...lookup, policy }, search, hidden)
  }
  if (
    !found ||
    (search.errors.length > 0 && isSettledPROtherThanRemembered(found.data, fallbackPRNumber))
  ) {
    return assemblePRRefreshWithoutPROutcome(search.errors, policy.rejectedPRUrls)
  }
  const { data, dataRepo } = found
  const headDivergedFromMergedPRAtOid = await linkedMergedPRDivergedHeadOid(
    data,
    linkedPRNumber,
    explicitCurrentHeadOid,
    async (candidate, headOid) => {
      const relationship = await mergedHeadCheck.relationship(
        candidate,
        dataRepo ?? ownerRepoFromPullRequestUrl(candidate.url),
        headOid
      )
      return relationship === 'associated' ? 'unknown' : relationship
    }
  )
  if (
    await shouldHideSettledBranchPR({
      context,
      data,
      dataRepo,
      explicitCurrentHeadOid,
      fallbackPRNumber,
      mergedBranchLookupNumber: hidden?.data.number ?? null,
      options,
      mergedPRHeadRelationship: mergedHeadCheck.relationship,
      hideMergedImplicitPR: mergedHeadCheck.hidesMergedPR
    })
  ) {
    return assemblePRRefreshWithoutPROutcome(search.errors)
  }

  const { mergeable, stack, stackMergeMetadata, conflictSummary } = await derivePRRefreshData({
    data,
    dataRepo,
    repoPath,
    connectionId,
    localGitOptions,
    ghOptions,
    executionScope,
    usedExactNumberLookup: found.byNumber,
    includeDerivedData: options.includeDerivedData
  })

  return assemblePRRefreshFoundOutcome({
    data,
    dataRepo,
    dataHeadRepo: pullRequestHeadRepository(data, dataRepo) ?? found.headRepo,
    stack,
    mergeable,
    stackMergeMetadata,
    confirmedContainedHeadOid: mergedHeadCheck.confirmedContainedOid(),
    headDivergedFromMergedPRAtOid,
    conflictSummary
  })
}
