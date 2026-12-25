import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type {
  CreateHostedReviewInput,
  CreateHostedReviewResult,
  HostedReviewCreationEligibility,
  HostedReviewCreationEligibilityArgs,
  HostedReviewLookupOutcome
} from '../../shared/source-control/hosted-review/hosted-review-contracts'
import { supportsHostedReviewCreation } from '../../shared/source-control/hosted-review/hosted-review-creation-providers'
import { normalizeHostedReviewBaseRef } from '../../shared/source-control/hosted-review/hosted-review-refs'
import { getPullRequestFork } from '../github/client/create/fork-pull-request-target'
import { getRepoSlug } from '../github/client/fetch/repo-slug-upstream'
import { isDefaultGitHubHost } from '../../shared/github/repositories/repository-identity-key'
import {
  detectHostedReviewProvider,
  getForgeProviderForRepository
} from './forge-provider-detection'
import { invalidateHostedReviewBranchCache } from './hosted-review-branch-cache'
import { getHostedReviewForBranch } from './hosted-review'
import { blockedEligibilityToCreateResult } from './hosted-review-creation-blocking'
import {
  getCurrentBranchAndHead,
  getDefaultBaseRef,
  getHostedReviewUpstreamStatus,
  hasUncommittedChanges,
  hostedReviewExecutionContext,
  probeHostedReviewBaseRef,
  stripRefPrefix,
  type HostedReviewBaseProbe
} from './hosted-review-creation-git-state'
import { isProviderAuthenticated, reviewCopy } from './hosted-review-creation-provider'
import { hostedReviewSshConnectionId } from './hosted-review-execution-host'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from './hosted-review-git-options'

// Ignore legacy wire connectionId; only the resolved execution host authorizes routing.
type HostedReviewCreationEligibilityInput = Omit<
  HostedReviewCreationEligibilityArgs,
  'connectionId'
> & {
  executionHostId: ExecutionHostId
  // Create enforces submitted base; renderer preview may correct a local-only parent.
  enforceBaseOnRemote?: boolean
  targetRepo?: string
} & HostedReviewExecutionOptions

async function prepareHostedReviewBase(
  repoPath: string,
  executionHostId: ExecutionHostId,
  input: CreateHostedReviewInput,
  options: HostedReviewExecutionOptions = {}
): Promise<CreateHostedReviewResult | string> {
  const requestedHead = input.head ? stripRefPrefix(input.head).trim() : ''
  const { branch: currentBranch, headOid } = await getCurrentBranchAndHead(
    repoPath,
    executionHostId,
    options
  )
  const copy = reviewCopy(input.provider)
  if (requestedHead && requestedHead !== currentBranch) {
    return {
      ok: false,
      code: 'validation',
      error: `Create ${copy.shortLabel} failed: switch back to the selected branch before creating a ${copy.reviewLabel}.`,
      reason: 'branch_changed'
    }
  }

  try {
    const [dirty, upstreamStatus, baseProbe] = await Promise.all([
      hasUncommittedChanges(repoPath, executionHostId, options),
      getHostedReviewUpstreamStatus(repoPath, executionHostId, options),
      probeHostedReviewBaseRef(input.base.trim(), repoPath, executionHostId, options)
    ])
    const submittedBase = normalizeHostedReviewBaseRef(baseProbe.ref)
    const eligibility = await getHostedReviewCreationEligibility(
      {
        repoPath,
        branch: requestedHead || currentBranch,
        base: input.base,
        hasUncommittedChanges: dirty,
        hasUpstream: upstreamStatus.hasUpstream,
        ahead: upstreamStatus.ahead,
        behind: upstreamStatus.behind,
        currentHeadOid: headOid,
        executionHostId,
        // Providers use submitted base verbatim; recheck remote resolvability at creation.
        enforceBaseOnRemote: true,
        targetRepo: input.targetRepo,
        ...options
      },
      baseProbe
    )
    // Recheck stale renderer eligibility in main before submission.
    const blocked = blockedEligibilityToCreateResult(eligibility, submittedBase)
    // Missing auth is the actionable root cause; retrying an unauthenticated lookup never succeeds.
    if (blocked && !blocked.ok && blocked.code === 'auth_required') {
      return blocked
    }
    // Unavailable lookup can hide a real review; refuse duplicate creation.
    if (eligibility.reviewLookupOutcome === 'unavailable') {
      return {
        ok: false,
        code: 'validation',
        error: `Create ${copy.shortLabel} failed: Orca could not confirm whether this branch already has a ${copy.reviewLabel}. Retry once the ${copy.providerName} lookup succeeds.`,
        reason: 'review_lookup_unavailable'
      }
    }
    return blocked ?? baseProbe.ref
  } catch (error) {
    console.warn('Hosted review creation preflight failed:', error)
    return {
      ok: false,
      code: 'validation',
      error: `Create ${copy.shortLabel} failed: could not verify branch status. Refresh source control and try again.`,
      reason: 'branch_status_unverified'
    }
  }
}

export async function getHostedReviewCreationEligibility(
  args: HostedReviewCreationEligibilityInput,
  preparedBase?: HostedReviewBaseProbe
): Promise<HostedReviewCreationEligibility> {
  const branch = stripRefPrefix(args.branch).trim()
  const provider = await detectHostedReviewProvider({
    repoPath: args.repoPath,
    executionHostId: args.executionHostId,
    ...hostedReviewExecutionContext(args)
  })
  // Read before the lookup, so credentials that arrive during it still count as new.
  const pendingCredentials =
    provider === 'gitea'
      ? await (await import('../gitea/first-credentials')).pendingFirstGiteaCredentials()
      : null
  // Preview may replace a local-only parent candidate with a remotely resolvable default.
  const requestedBase = args.base?.trim()
  const baseProbe = requestedBase
    ? (preparedBase ??
      (await probeHostedReviewBaseRef(requestedBase, args.repoPath, args.executionHostId, args)))
    : null
  const candidateBase = baseProbe?.ref ?? null
  const candidateBaseOnRemote = baseProbe?.onRemote === true
  let defaultBaseRef: string | null
  if (candidateBase && candidateBaseOnRemote) {
    defaultBaseRef = candidateBase
  } else {
    const repoDefaultBaseRef = await getDefaultBaseRef(args.repoPath, args.executionHostId, args)
    defaultBaseRef = repoDefaultBaseRef ?? candidateBase
  }
  const baseBranch = defaultBaseRef ? normalizeHostedReviewBaseRef(defaultBaseRef) : null
  let review: Awaited<ReturnType<typeof getHostedReviewForBranch>> = null
  // Preserve lookup uncertainty separately from authoritative absence.
  let lookupFailed = false
  try {
    review = await getHostedReviewForBranch({
      repoPath: args.repoPath,
      branch,
      ...(provider === 'gitea' && baseBranch ? { creationBaseBranch: baseBranch } : {}),
      linkedGitHubPR: args.linkedGitHubPR ?? null,
      fallbackGitHubPR: args.linkedGitHubPR == null ? (args.fallbackGitHubPR ?? null) : null,
      linkedGitLabMR: args.linkedGitLabMR ?? null,
      linkedBitbucketPR: args.linkedBitbucketPR ?? null,
      linkedAzureDevOpsPR: args.linkedAzureDevOpsPR ?? null,
      linkedGiteaPR: args.linkedGiteaPR ?? null,
      currentHeadOid: args.currentHeadOid ?? null,
      executionHostId: args.executionHostId,
      // The acted-on worktree earns active pacing so external review creation promptly blocks duplicates (#11532).
      active: true,
      requireFreshAbsence: true,
      ...hostedReviewExecutionContext(args)
    })
  } catch (error) {
    // Record unavailable and continue eligibility; do not turn failed lookup into no review.
    lookupFailed = true
    console.warn('Hosted review lookup failed; treating existing-review as unavailable:', error)
  }

  const reviewLookupOutcome: HostedReviewLookupOutcome = review
    ? 'found'
    : lookupFailed
      ? 'unavailable'
      : 'not_found'
  const githubRepository =
    provider === 'github'
      ? await getRepoSlug(
          args.repoPath,
          hostedReviewSshConnectionId(args.executionHostId),
          args
        ).catch(() => null)
      : null
  const fork =
    provider === 'github' && !review
      ? await getPullRequestFork(args.repoPath, githubRepository, args)
      : undefined
  const baseResult = {
    provider,
    review: review ? { number: review.number, url: review.url } : null,
    reviewLookupOutcome,
    defaultBaseRef,
    head: branch || null,
    ...(fork ? { fork } : {}),
    ...(!fork && githubRepository && isDefaultGitHubHost(githubRepository.host)
      ? { stackedCreationSupported: true }
      : {})
  }

  if (!branch || branch === 'HEAD') {
    return { ...baseResult, canCreate: false, blockedReason: 'detached_head', nextAction: null }
  }
  if (review) {
    return {
      ...baseResult,
      canCreate: false,
      blockedReason: 'existing_review',
      nextAction: 'open_existing_review'
    }
  }
  if (!supportsHostedReviewCreation(provider)) {
    return {
      ...baseResult,
      canCreate: false,
      blockedReason: 'unsupported_provider',
      nextAction: null
    }
  }
  // A caller that does not send the parent creates in origin, where equal names are one branch.
  const toParent = fork?.parent && (!args.enforceBaseOnRemote || args.targetRepo === fork.parent)
  if (baseBranch && branch === baseBranch && !toParent) {
    return { ...baseResult, canCreate: false, blockedReason: 'default_branch', nextAction: null }
  }
  if (args.hasUncommittedChanges) {
    return { ...baseResult, canCreate: false, blockedReason: 'dirty', nextAction: 'commit' }
  }
  if (args.hasUpstream === false) {
    return { ...baseResult, canCreate: false, blockedReason: 'no_upstream', nextAction: 'publish' }
  }
  if (args.hasUpstream !== true) {
    return { ...baseResult, canCreate: false, blockedReason: null, nextAction: null }
  }
  if ((args.behind ?? 0) > 0) {
    return { ...baseResult, canCreate: false, blockedReason: 'needs_sync', nextAction: 'sync' }
  }
  // Every answer below needs the token, and new credentials can also turn the lookup above around.
  if (await pendingCredentials?.changed) {
    return getHostedReviewCreationEligibility(args, baseProbe ?? undefined)
  }
  const authenticated = await isProviderAuthenticated(
    provider,
    args.repoPath,
    args.executionHostId,
    args
  )
  if (!authenticated) {
    return {
      ...baseResult,
      canCreate: false,
      blockedReason: 'auth_required',
      nextAction: 'authenticate'
    }
  }
  if ((args.ahead ?? 0) > 0) {
    return { ...baseResult, canCreate: false, blockedReason: 'needs_push', nextAction: 'push' }
  }
  // Block local-only submitted bases because providers use them verbatim.
  if (args.enforceBaseOnRemote && candidateBase && !candidateBaseOnRemote) {
    return {
      ...baseResult,
      canCreate: false,
      blockedReason: 'base_not_on_remote',
      nextAction: null
    }
  }
  // Unknown review existence cannot authorize Create.
  return {
    ...baseResult,
    canCreate: lookupFailed ? false : Boolean(baseBranch),
    blockedReason: null,
    nextAction: null
  }
}

/** Consistent refusal for provider types this build cannot create. */
export const UNSUPPORTED_HOSTED_REVIEW_PROVIDER: CreateHostedReviewResult = {
  ok: false,
  code: 'unsupported_provider',
  error: 'Creating reviews for this provider is not supported yet.',
  reason: 'provider_not_supported'
}

export async function createHostedReview(
  repoPath: string,
  input: CreateHostedReviewInput,
  executionHostId: ExecutionHostId,
  options: HostedReviewExecutionOptions = {}
): Promise<CreateHostedReviewResult> {
  if (!supportsHostedReviewCreation(input.provider)) {
    return UNSUPPORTED_HOSTED_REVIEW_PROVIDER
  }
  const provider = await getForgeProviderForRepository({
    repoPath,
    executionHostId,
    ...hostedReviewExecutionContext(options)
  })
  if (provider?.id !== input.provider || !provider.createReview) {
    const copy = reviewCopy(input.provider)
    return {
      ok: false,
      code: 'unsupported_provider',
      error: `Creating ${copy.reviewLabel}s requires a ${copy.providerName} remote.`,
      reason: 'unsupported_provider'
    }
  }
  const base = await prepareHostedReviewBase(repoPath, executionHostId, input, options)
  if (typeof base !== 'string') {
    return base
  }
  const resolvedInput = { ...input, base }
  const localGitOptions = getHostedReviewLocalGitOptions(options)
  const result =
    Object.keys(localGitOptions).length > 0
      ? await provider.createReview(repoPath, resolvedInput, executionHostId, options)
      : await provider.createReview(repoPath, resolvedInput, executionHostId)
  if (result.ok) {
    // Retire long-lived negative answers immediately after Orca creates a review (#11532).
    invalidateHostedReviewBranchCache(repoPath, executionHostId)
  }
  return result
}
