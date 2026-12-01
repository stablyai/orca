import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { normalizeGitRemoteUrl } from '../../shared/git/remotes/git-remote-identity'
import { getPublicForgeProviderForHost } from '../../shared/git/remotes/public-forge-host'
import { normalizeCnbReviewRepository } from '../../shared/source-control/hosted-review/cnb-review-configuration'
import {
  normalizeHostedReviewBaseRef,
  normalizeHostedReviewHeadRef
} from '../../shared/source-control/hosted-review/hosted-review-refs'
import type { HostedReviewInfo } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import type {
  ForgeProvider,
  ForgeProviderRepositoryContext,
  ForgeReviewForBranchInput
} from '../source-control/forge-provider'
import { getHostedReviewLocalGitOptions } from '../source-control/hosted-review-git-options'
import { hostedReviewSshConnectionId } from '../source-control/hosted-review-execution-host'
import { readRemoteUrl } from '../git/remotes/remote-url-probe'
import { shouldHideMergedImplicitReview } from '../source-control/branch-review-selection'
import { HostedReviewApiRequestError } from '../source-control/hosted-review-api-request'
import { cnbCreateFailure, cnbRequest } from './review-api'
import { getCnbReviewChecks } from './review-checks'
import { getCnbReviewToken } from '../host/cnb-review-credential'

const PR_PAGE_SIZE = 100

const pullNumberSchema = lazyZodSchema(() =>
  z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(z.number().int().positive())
)
const createdPullSchema = lazyZodSchema(() => z.object({ number: pullNumberSchema }))
const pullSchema = lazyZodSchema(() => {
  const ref = z
    .object({
      ref: z.string().optional(),
      sha: z.string().optional(),
      repo: z.object({ path: z.string().optional() }).nullish()
    })
    .nullish()
  return z.object({
    number: pullNumberSchema,
    title: z.string(),
    state: z.enum(['open', 'closed', 'merged']),
    is_merged: z.boolean().optional(),
    is_wip: z.boolean().optional(),
    mergeable_state: z.string().optional(),
    updated_at: z.string().optional(),
    closed_at: z.string().nullish(),
    head: ref,
    base: ref
  })
})
const pullsSchema = lazyZodSchema(() => z.array(pullSchema))
const filesSchema = lazyZodSchema(() =>
  z.array(z.object({ filename: z.string(), status: z.string() }))
)

export async function getCnbReviewFiles(
  context: ForgeProviderRepositoryContext & { number: number; reviewUrl: string }
) {
  const repo = await resolveRepository(context)
  if (
    !repo ||
    !Number.isSafeInteger(context.number) ||
    context.number <= 0 ||
    pullUrl(repo, context.number) !== context.reviewUrl
  ) {
    throw new Error('The CNB review repository changed. Refresh the review.')
  }
  return filesSchema.parse(
    await cnbRequest(`${pullPath(repo)}/${context.number}/files`, getCnbReviewToken())
  )
}

export function parseCnbReviewRemote(remote: string): string | null {
  const identity = normalizeGitRemoteUrl(remote)
  if (!identity) {
    return null
  }
  const slash = identity.indexOf('/')
  if (getPublicForgeProviderForHost(identity.slice(0, slash)) !== 'cnb') {
    return null
  }
  const repo = identity.slice(slash + 1)
  try {
    const parts = repo.split('/').map(decodeURIComponent)
    return parts.some((part) => part.includes('/'))
      ? null
      : normalizeCnbReviewRepository(parts.join('/'))
  } catch {
    return null
  }
}

async function resolveRepository(context: ForgeProviderRepositoryContext): Promise<string | null> {
  const remote = await readRemoteUrl(
    {
      repoPath: context.repoPath,
      connectionId: hostedReviewSshConnectionId(context.executionHostId),
      ...getHostedReviewLocalGitOptions(context)
    },
    'origin'
  ).catch(() => null)
  return remote ? parseCnbReviewRemote(remote) : null
}

function pullPath(repo: string): string {
  return `${repo.split('/').map(encodeURIComponent).join('/')}/-/pulls`
}

function pullUrl(repo: string, number: number): string {
  return `https://cnb.cool/${pullPath(repo)}/${number}`
}

async function projectPull(
  repo: string,
  pull: z.infer<typeof pullSchema>,
  token: string | null
): Promise<HostedReviewInfo> {
  // CNB's PR-scoped checks can run on its synthetic merge commit.
  const checks = await getCnbReviewChecks(`${pullPath(repo)}/${pull.number}`, token)
  const state = pull.is_merged
    ? 'merged'
    : pull.state === 'open' && pull.is_wip
      ? 'draft'
      : pull.state
  return {
    provider: 'cnb',
    number: pull.number,
    title: pull.title,
    state,
    url: pullUrl(repo, pull.number),
    updatedAt: pull.updated_at ?? pull.closed_at ?? '',
    headSha: pull.head?.sha,
    baseRefName: normalizeHostedReviewBaseRef(pull.base?.ref ?? ''),
    status: checks?.state ?? 'neutral',
    ...(checks ? { checksSummary: checks.summary, cnbChecks: checks.rows } : {}),
    mergeable:
      pull.mergeable_state === 'mergeable'
        ? 'MERGEABLE'
        : pull.mergeable_state === 'conflict'
          ? 'CONFLICTING'
          : 'UNKNOWN'
  }
}

async function lookupByNumber(repo: string, number: number, token: string | null) {
  if (!Number.isSafeInteger(number) || number <= 0) {
    return null
  }
  const payload = await cnbRequest(`${pullPath(repo)}/${number}`, token).catch((error: unknown) => {
    if (error instanceof HostedReviewApiRequestError && error.status === 404) {
      return null
    }
    throw error
  })
  return payload ? projectPull(repo, pullSchema.parse(payload), token) : null
}

async function lookupByBranch(
  repo: string,
  input: ForgeReviewForBranchInput,
  token: string | null
) {
  let latestClosed: z.infer<typeof pullSchema> | undefined
  for (let page = 1; ; page += 1) {
    const query = new URLSearchParams({
      state: 'all',
      order_by: '-updated_at',
      page: String(page),
      page_size: String(PR_PAGE_SIZE)
    })
    const pulls = pullsSchema.parse(await cnbRequest(`${pullPath(repo)}?${query}`, token))
    const matching = pulls.filter(
      (pull) =>
        normalizeHostedReviewHeadRef(pull.head?.ref ?? '') === input.branch &&
        (!pull.head?.repo?.path || pull.head.repo.path === repo)
    )
    const open = matching.find((pull) => pull.state === 'open')
    if (open) {
      return projectPull(repo, open, token)
    }
    latestClosed ??= matching.find(
      (pull) =>
        !shouldHideMergedImplicitReview(
          pull.is_merged ? 'merged' : pull.state,
          null,
          pull.head?.sha,
          input.currentHeadOid ?? null
        )
    )
    if (pulls.length < PR_PAGE_SIZE) {
      return latestClosed ? projectPull(repo, latestClosed, token) : null
    }
    if (page === 10) {
      throw new Error('CNB branch lookup exceeded its review scan limit')
    }
  }
}

export const cnbForgeProvider = {
  id: 'cnb',
  supportsReviewCreation: true,
  resolveRepository,
  async getReviewForBranch(input) {
    const repo = await resolveRepository(input)
    if (!repo) {
      return null
    }
    const token = getCnbReviewToken()
    if (input.linkedReviewNumber) {
      const linked = await lookupByNumber(repo, input.linkedReviewNumber, token)
      if (linked) {
        return linked
      }
    }
    return input.branch ? lookupByBranch(repo, input, token) : null
  },
  async getReviewByNumber(input) {
    const repo = await resolveRepository(input)
    return repo ? lookupByNumber(repo, input.number, getCnbReviewToken()) : null
  },
  async createReview(repoPath, input, executionHostId, options) {
    const repo = await resolveRepository({ ...options, repoPath, executionHostId })
    const token = getCnbReviewToken()
    if (!repo || !input.head || input.draft) {
      return {
        ok: false,
        code: 'validation',
        reason: 'rejected',
        error: 'Select a CNB repository and a source branch for the pull request.'
      }
    }
    if (!token) {
      return cnbCreateFailure(
        new HostedReviewApiRequestError('CNB access required', { status: 401 })
      )
    }
    try {
      const pull = createdPullSchema.parse(
        await cnbRequest(pullPath(repo), token, {
          head: normalizeHostedReviewHeadRef(input.head),
          base: normalizeHostedReviewBaseRef(input.base),
          title: input.title,
          ...(input.body ? { body: input.body } : {})
        })
      )
      return { ok: true, number: pull.number, url: pullUrl(repo, pull.number) }
    } catch (error) {
      return cnbCreateFailure(error)
    }
  }
} satisfies ForgeProvider
