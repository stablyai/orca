import type { PRRefreshOutcome } from '../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { ghRepoExecOptions } from '../../repositories/github-repository-identity'
import type { GitHubRepositoryIdentity as OwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import { mergedPRHeadMembership } from '../../pull-requests/refresh/merged-pr-head-membership'
import type { MergedPRHeadRelationship } from '../../pull-requests/refresh/merged-pr-commit-membership'
import { resolveGitHubApiRepositoryCandidates } from '../../repositories/github-api-repository'
import { hasNoResolvableLocalGitRemotes } from '../../repositories/local-git-remote-availability'
import { exactRepositoryCandidates, linkedPRUrlRepository } from '../pull-request-lookup-candidates'
import {
  ownerRepoFromPullRequestUrl,
  type HostedReviewLocalGitOptions
} from './../github-exec-scope'
import { prRefreshUpstreamError } from './../gh-error-predicates'
import {
  isMergedImplicitPR,
  shouldHideMergedImplicitPR,
  getCurrentHeadOid,
  pullRequestHeadRepository,
  linkedMergedPRDivergedHeadOid,
  type PullRequestLookupData,
  type GitHubPRBranchLookupOptions
} from './pull-request-lookup-data'
import { lookupPRByBranchName } from './pr-branch-lookup'
import { lookupPRByNumber } from './pr-number-lookup'
import { derivePRRefreshData } from './branch-lookup-derived-data'
import { assemblePRRefreshFoundOutcome } from './pr-refresh-outcome-assembly'
import { branchHeadKey, getConfiguredPushHead, getTrackedUpstreamHead } from './branch-review-heads'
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
  let data: PullRequestLookupData | null = null
  let dataRepo: OwnerRepo | null = null
  let dataHeadRepo: OwnerRepo | null = headRepo
  let trackedRepositoryUnresolved = false
  let pendingBranchLookupError: unknown
  let hasPendingBranchLookupError = false
  let currentHeadOidForMergedImplicit: string | null | undefined
  let usedExactNumberLookup = false
  const defaultBranchPRContext: ImplicitDefaultBranchPRContext = {
    originHeadRepo: headRepo,
    secondaryHeads: [],
    branchName,
    linkedPRNumber,
    repoPath,
    connectionId,
    localGitOptions,
    ghOptions
  }
  const implicitPRPolicy = createImplicitDefaultBranchPRPolicy(defaultBranchPRContext)
  const lookupOptions = { candidates, ghOptions, executionScope, reads }
  const implicitLookupOptions = { ...lookupOptions, policy: implicitPRPolicy }

  const explicitCurrentHeadOid =
    typeof options.currentHeadOid === 'string' && options.currentHeadOid.trim().length > 0
      ? options.currentHeadOid.trim()
      : null
  let confirmedContainedHeadOid: string | null = null
  const mergedPRHeadRelationship = async (
    candidate: PullRequestLookupData,
    candidateRepo: OwnerRepo | null,
    headOid: string | null
  ): Promise<MergedPRHeadRelationship> => {
    if (!candidateRepo || !headOid) {
      return 'unknown'
    }
    const membership = await mergedPRHeadMembership({
      ownerRepo: candidateRepo,
      prNumber: candidate.number,
      prHeadOid: candidate.headRefOid,
      baseRefName: candidate.baseRefName,
      headOid,
      ghOptions,
      repoPath,
      connectionId,
      localGitOptions
    })
    if (membership === 'contained') {
      confirmedContainedHeadOid = headOid
    }
    return membership
  }
  const hideMergedImplicitPR = async (
    candidate: PullRequestLookupData | null,
    candidateRepo: OwnerRepo | null
  ) => {
    if (!candidate || !isMergedImplicitPR(candidate, linkedPRNumber)) {
      return false
    }
    // Prefer the actual worktree head; main-repo HEAD can differ for secondary worktrees.
    currentHeadOidForMergedImplicit ??=
      explicitCurrentHeadOid !== null
        ? explicitCurrentHeadOid
        : await getCurrentHeadOid(repoPath, connectionId, localGitOptions)
    if (!shouldHideMergedImplicitPR(candidate, linkedPRNumber, currentHeadOidForMergedImplicit)) {
      return false
    }
    // Historical association keeps the review visible without granting cleanup containment proof.
    return !['contained', 'associated'].includes(
      await mergedPRHeadRelationship(candidate, candidateRepo, currentHeadOidForMergedImplicit)
    )
  }

  if (typeof linkedPRNumber === 'number') {
    usedExactNumberLookup = true
    const exactLookup = await lookupPRByNumber({
      ...lookupOptions,
      number: linkedPRNumber,
      reads: { ...reads, batchSidebar: true }
    })
    data = exactLookup.data
    dataRepo = exactLookup.dataRepo
  } else if (branchName) {
    // During a rebase (detached HEAD) branch is empty; an empty --head filter makes gh return an arbitrary PR.
    const branchLookup = await lookupPRByBranchName({
      ...implicitLookupOptions,
      headRepo,
      headRepoInferred: true,
      branchName,
      currentHeadOid: explicitCurrentHeadOid
    })
    data = branchLookup.data
    dataRepo = branchLookup.dataRepo
    dataHeadRepo = branchLookup.dataHeadRepo ?? headRepo
    if ('pendingError' in branchLookup) {
      pendingBranchLookupError = branchLookup.pendingError
      hasPendingBranchLookupError = true
    }
    // Tracked upstream, then the configured push head, disambiguate head branch and fork owner.
    const triedHeads = new Set(headRepo ? [branchHeadKey(headRepo, branchName)] : [])
    // Manual refresh re-reads this worktree's branch Git config, not owner/repo identity.
    const headArgs = [repoPath, branchName, connectionId, localGitOptions] as const
    const secondaryHeads = [
      () => getTrackedUpstreamHead(...headArgs, headRepo, options.userRefresh === true),
      () => getConfiguredPushHead(...headArgs, options.userRefresh === true)
    ]
    for (const resolveHead of secondaryHeads) {
      const head = data ? null : await resolveHead()
      if (head === 'unresolved-repository') {
        trackedRepositoryUnresolved = true
        continue
      }
      const key = head ? branchHeadKey(head.headRepo, head.branch.branchName) : null
      if (!head || !key || triedHeads.has(key)) {
        continue
      }
      triedHeads.add(key)
      defaultBranchPRContext.secondaryHeads.push(head)
      const headLookup = await lookupPRByBranchName({
        ...implicitLookupOptions,
        headRepo: head.headRepo,
        headRepoInferred: false,
        branchName: head.branch.branchName
      })
      data = headLookup.data
      dataRepo = headLookup.dataRepo
      if (!hasPendingBranchLookupError && 'pendingError' in headLookup) {
        pendingBranchLookupError = headLookup.pendingError
        hasPendingBranchLookupError = true
      }
      if (data) {
        dataHeadRepo = headLookup.dataHeadRepo ?? head.headRepo
      }
    }
  }
  let mergedBranchLookupNumber: number | null = null
  // PR numbers are per repository, so a remembered number is re-read only where it was just hidden.
  let hiddenFallbackRepo: OwnerRepo | null = null
  if (await hideMergedImplicitPR(data, dataRepo)) {
    mergedBranchLookupNumber = data?.number ?? null
    hiddenFallbackRepo = mergedBranchLookupNumber === fallbackPRNumber ? dataRepo : null
    data = null
    dataRepo = null
    dataHeadRepo = headRepo
  }
  if (
    !data &&
    typeof linkedPRNumber !== 'number' &&
    typeof fallbackPRNumber === 'number' &&
    (!trackedRepositoryUnresolved || hiddenFallbackRepo)
  ) {
    usedExactNumberLookup = true
    const fallbackLookup = await lookupPRByNumber({
      ...implicitLookupOptions,
      candidates: hiddenFallbackRepo ? [hiddenFallbackRepo] : candidates,
      number: fallbackPRNumber
    })
    if (!hiddenFallbackRepo || fallbackLookup.data?.number === fallbackPRNumber) {
      data = fallbackLookup.data
      dataRepo = fallbackLookup.dataRepo
    }
  }
  if (!data) {
    if (hasPendingBranchLookupError) {
      return prRefreshUpstreamError(pendingBranchLookupError)
    }
    return {
      kind: 'no-pr',
      fetchedAt: Date.now(),
      ...(implicitPRPolicy.rejectedPRUrls.size > 0
        ? { rejectedPRUrls: [...implicitPRPolicy.rejectedPRUrls] }
        : {})
    }
  }
  dataHeadRepo = pullRequestHeadRepository(data, dataRepo) ?? dataHeadRepo
  const headDivergedFromMergedPRAtOid = await linkedMergedPRDivergedHeadOid(
    data,
    linkedPRNumber,
    explicitCurrentHeadOid,
    async (candidate, headOid) => {
      const relationship = await mergedPRHeadRelationship(
        candidate,
        dataRepo ?? ownerRepoFromPullRequestUrl(candidate.url),
        headOid
      )
      return relationship === 'associated' ? 'unknown' : relationship
    }
  )
  if (
    await shouldHideSettledBranchPR({
      context: defaultBranchPRContext,
      data,
      dataRepo,
      explicitCurrentHeadOid,
      fallbackPRNumber,
      mergedBranchLookupNumber,
      acceptMergedFallbackPR: options.acceptMergedFallbackPR,
      mergedPRHeadRelationship,
      hideMergedImplicitPR
    })
  ) {
    return { kind: 'no-pr', fetchedAt: Date.now() }
  }

  const { mergeable, stack, stackMergeMetadata, conflictSummary } = await derivePRRefreshData({
    data,
    dataRepo,
    repoPath,
    connectionId,
    localGitOptions,
    ghOptions,
    executionScope,
    usedExactNumberLookup,
    includeDerivedData: options.includeDerivedData
  })

  return assemblePRRefreshFoundOutcome({
    data,
    dataRepo,
    dataHeadRepo,
    stack,
    mergeable,
    stackMergeMetadata,
    confirmedContainedHeadOid,
    headDivergedFromMergedPRAtOid,
    conflictSummary
  })
}
