import { isUnresolvedSshHostAlias } from '../../shared/git/remotes/git-remote-host-alias'
import { normalizeGitRemoteUrl } from '../../shared/git/remotes/git-remote-identity'
import { getPublicForgeProviderForHost } from '../../shared/git/remotes/public-forge-host'
import { changedHostedReviewRouteResult } from '../source-control/hosted-review-creation-blocking'
import { readRemoteUrl } from '../git/remotes/remote-url-probe'
import { isStableMissingGitRemoteError } from '../git/remotes/stable-missing-git-remote-error'
import { requireReachableGitRoute } from '../providers/execution-host-provider-dispatch'
import { createRemoteRefProbeCache } from '../git/remotes/remote-ref-probe-cache'
import type {
  ForgeProvider,
  ForgeProviderRepositoryContext
} from '../source-control/forge-provider'
import { hostedReviewSshConnectionId } from '../source-control/hosted-review-execution-host'
import { getHostedReviewLocalGitOptions } from '../source-control/hosted-review-git-options'
export function gitCodeSlug(remote: string | null): string | null {
  const path = remote
    ?.trim()
    .match(
      /^(?:https:\/\/(?:[^\s/?#@]+@)?(?:www\.)?gitcode\.com(?::443)?\/|ssh:\/\/git@gitcode\.com(?::22)?\/|git@gitcode\.com:)([\w.-]+\/[\w.-]+?)\/?$/i
    )?.[1]
    .replace(/\.git$/i, '')
  return path && path.split('/').every((part) => part && part !== '.' && part !== '..')
    ? path.toLowerCase()
    : null
}

const repositories = createRemoteRefProbeCache(gitCodeSlug)

function resolveGitCodeRepository(context: ForgeProviderRepositoryContext) {
  return repositories.get(
    context.repoPath,
    'origin',
    hostedReviewSshConnectionId(context.executionHostId),
    getHostedReviewLocalGitOptions(context)
  )
}

function isExternalMirror(remote: string): boolean {
  const host = normalizeGitRemoteUrl(remote)?.split('/')[0]
  if (!host || getPublicForgeProviderForHost(host) === 'gitcode') {
    return false
  }
  return /^https?:\/\//i.test(remote.trim()) || !isUnresolvedSshHostAlias(host)
}

async function resolveRepositoryPair(context: ForgeProviderRepositoryContext) {
  requireReachableGitRoute(context.executionHostId)
  const source = await resolveGitCodeRepository(context)
  if (!source) {
    throw new Error('Could not resolve the GitCode origin.')
  }
  try {
    const remote = await readRemoteUrl(
      { repoPath: context.repoPath, ...getHostedReviewLocalGitOptions(context) },
      'upstream'
    )
    const target = gitCodeSlug(remote)
    if (target) {
      return { source, target }
    }
    if (remote && isExternalMirror(remote)) {
      return { source, target: source }
    }
    throw new Error('Could not identify the upstream repository.')
  } catch (error) {
    if (isStableMissingGitRemoteError(error)) {
      return { source, target: source, missingUpstream: true }
    }
    throw error
  }
}

export async function gitCodeRepositoryPair(context: ForgeProviderRepositoryContext) {
  const { source, target } = await resolveRepositoryPair(context)
  return { source, target }
}

export const gitCodeForgeProvider = {
  id: 'gitcode',
  supportsReviewCreation: true,
  resolveRepository: resolveGitCodeRepository,
  async getReviewForBranch(input) {
    if (!input.linkedReviewUrl && !input.branch.trim()) {
      return null
    }
    const { gitCodeBranchReview, gitCodeForkParent, gitCodeReviewByNumber, parseGitCodeReviewUrl } =
      await import('./pull-requests')
    if (input.linkedReviewUrl) {
      const target = parseGitCodeReviewUrl(input.linkedReviewUrl)
      const pair = await resolveRepositoryPair(input)
      // Keep workspace-scoped lookups bound to origin, upstream, or an origin-only fork's parent.
      const allowed =
        target.slug === pair.source ||
        target.slug === pair.target ||
        (pair.missingUpstream && target.slug === (await gitCodeForkParent(pair.source, input)))
      if (!allowed) {
        throw new Error(
          'Access denied: linked GitCode pull request does not belong to this repository.'
        )
      }
      return gitCodeReviewByNumber(target.slug, target.number, input)
    }
    const pair = await resolveRepositoryPair(input)
    const { source: slug, target: upstream } = pair
    if (upstream !== slug) {
      const review = await gitCodeBranchReview(upstream, input, slug)
      if (review?.state === 'open' || review?.state === 'draft') {
        return review
      }
      const local = await gitCodeBranchReview(slug, input)
      if (!review || local?.state === 'open' || local?.state === 'draft') {
        return local
      }
      return local && Date.parse(local.updatedAt) > Date.parse(review.updatedAt) ? local : review
    }
    const local = await gitCodeBranchReview(slug, input)
    if (!pair.missingUpstream || local?.state === 'open' || local?.state === 'draft') {
      return local
    }
    let remote
    try {
      const parent = await gitCodeForkParent(slug, input)
      remote = parent && (await gitCodeBranchReview(parent, input, slug))
    } catch (error) {
      if (!local) {
        throw error
      }
      const { gitCodeAccessFailure } = await import('./connection-status')
      return { ...local, gitCodeParentLookupFailure: gitCodeAccessFailure(error) }
    }
    if (
      !remote ||
      (local &&
        remote.state !== 'open' &&
        remote.state !== 'draft' &&
        Date.parse(local.updatedAt) >= Date.parse(remote.updatedAt))
    ) {
      return local
    }
    return remote
  },
  async createReview(repoPath, input, executionHostId, options) {
    const context = { repoPath, executionHostId, ...options }
    let pair
    try {
      pair = await gitCodeRepositoryPair(context)
    } catch {
      return {
        ok: false,
        code: 'validation',
        reason: 'branch_status_unverified',
        error: 'Could not verify the GitCode target repository.'
      }
    }
    const routeChanged = changedHostedReviewRouteResult(input.repositoryRoute, pair)
    if (routeChanged) {
      return routeChanged
    }
    const body =
      input.useTemplate && !input.body?.trim()
        ? await (
            await import('../source-control/pull-request-template')
          ).readHostedPullRequestTemplate(repoPath, hostedReviewSshConnectionId(executionHostId))
        : input.body
    const { createGitCodeReview } = await import('./create-pull-request')
    return createGitCodeReview(pair.source, pair.target, { ...input, body }, context)
  },
  async getReviewByNumber(input) {
    const pair = await gitCodeRepositoryPair(input)
    const { gitCodeReviewByNumber } = await import('./pull-requests')
    return gitCodeReviewByNumber(pair.target, input.number, input)
  }
} satisfies ForgeProvider
