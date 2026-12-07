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

function resolveGitCodeRepository(context: ForgeProviderRepositoryContext, remoteName = 'origin') {
  return repositories.get(
    context.repoPath,
    remoteName,
    hostedReviewSshConnectionId(context.executionHostId),
    getHostedReviewLocalGitOptions(context)
  )
}

export async function gitCodeRepositoryPair(context: ForgeProviderRepositoryContext) {
  const source = await resolveGitCodeRepository(context)
  return source
    ? { source, target: (await resolveGitCodeRepository(context, 'upstream')) ?? source }
    : null
}

export const gitCodeForgeProvider = {
  id: 'gitcode',
  supportsReviewCreation: true,
  resolveRepository: resolveGitCodeRepository,
  async getReviewForBranch(input) {
    const pair = await gitCodeRepositoryPair(input)
    if (!pair) {
      return null
    }
    const { gitCodeBranchReview } = await import('./pull-requests')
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
    return gitCodeBranchReview(slug, input)
  },
  async createReview(repoPath, input, executionHostId, options) {
    const context = { repoPath, executionHostId, ...options }
    const pair = await gitCodeRepositoryPair(context)
    if (!pair) {
      return { ok: false, code: 'unsupported_provider', error: 'A GitCode origin is required.' }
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
    if (!pair) {
      return null
    }
    const { gitCodeReviewByNumber } = await import('./pull-requests')
    return gitCodeReviewByNumber(pair.target, input.number, input)
  }
} satisfies ForgeProvider
