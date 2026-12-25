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
import { lookupCheckedOutPR, readCheckedOutPR } from './checked-out-pull-request'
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
  let reviewRepositoryUnresolved = false
  const branchLookupErrors: unknown[] = []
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
    // A checked-out branch already accepts a merged PR only at its exact head.
    const settled = defaultBranchPRContext.checkedOut != null
    if (!candidate || settled || !isMergedImplicitPR(candidate, linkedPRNumber)) {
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
    ;({ data, dataRepo } = await lookupPRByNumber({
      ...lookupOptions,
      number: linkedPRNumber,
      reads: { ...reads, batchSidebar: true }
    }))
  } else if (branchName) {
    defaultBranchPRContext.checkedOut = await readCheckedOutPR(defaultBranchPRContext, options)
    // During a rebase (detached HEAD) branch is empty; an empty --head filter makes gh return an arbitrary PR.
    const branchLookup = await lookupPRByBranchName({
      ...implicitLookupOptions,
      headRepo,
      branchName
    })
    data = branchLookup.data
    dataRepo = branchLookup.dataRepo
    if ('pendingError' in branchLookup) {
      branchLookupErrors.push(branchLookup.pendingError)
      // A remembered number may belong to the repository that could not be read.
      reviewRepositoryUnresolved = headRepo !== null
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
        reviewRepositoryUnresolved = true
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
        branchName: head.branch.branchName
      })
      data = headLookup.data
      dataRepo = headLookup.dataRepo
      if ('pendingError' in headLookup) {
        branchLookupErrors.push(headLookup.pendingError)
        reviewRepositoryUnresolved = true
      }
      if (data) {
        dataHeadRepo = head.headRepo
      }
    }
    const recorded = await lookupCheckedOutPR(defaultBranchPRContext, data, implicitLookupOptions)
    if (recorded) {
      ;({ data, dataRepo } = recorded)
      dataHeadRepo = headRepo
      usedExactNumberLookup = true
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
    // The recorded number was already tried in its own repository and refused.
    fallbackPRNumber !== defaultBranchPRContext.checkedOut?.number &&
    (!reviewRepositoryUnresolved || hiddenFallbackRepo)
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
    if (branchLookupErrors.length > 0) {
      return prRefreshUpstreamError(branchLookupErrors[0])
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
