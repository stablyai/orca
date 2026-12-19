import { gitCodeSlug } from './provider'
import { parseWorkspaceReferenceUrl } from '../../shared/workspace-attachments/workspace-reference-identity'
import { gitCodeRequest, type GitCodeRequestContext } from './api-request'
import type { ForgeReviewForBranchInput } from '../source-control/forge-provider'
import { z } from 'zod'
import type { HostedReviewInfo } from '../../shared/source-control/hosted-review/hosted-review-contracts'

const pull = z.lazy(() =>
  z.object({
    number: z.number().int().positive(),
    title: z.string(),
    state: z.enum(['open', 'opened', 'merged', 'closed', 'locked']),
    mergeable: z.boolean().nullish(),
    pipeline_status: z.string().nullish(),
    mergeable_state: z.object({ conflict_passed: z.boolean().nullish() }).nullish(),
    draft: z.boolean().optional(),
    updated_at: z.string(),
    head: z.object({
      ref: z.string(),
      sha: z.string(),
      repo: z
        .object({ full_path: z.string().optional(), full_name: z.string().optional() })
        .nullable()
    })
  })
)

function review(slug: string, pr: z.infer<typeof pull>): HostedReviewInfo {
  const state =
    pr.state === 'opened' || pr.state === 'open'
      ? pr.draft
        ? 'draft'
        : 'open'
      : pr.state === 'locked'
        ? 'closed'
        : pr.state
  const conflictFree = pr.mergeable_state?.conflict_passed ?? pr.mergeable
  return {
    provider: 'gitcode',
    number: pr.number,
    title: pr.title,
    state,
    url: `https://gitcode.com/${slug}/merge_requests/${pr.number}`,
    updatedAt: pr.updated_at,
    headSha: pr.head.sha,
    status: pipelineStatus(pr.pipeline_status),
    mergeable:
      conflictFree === true ? 'MERGEABLE' : conflictFree === false ? 'CONFLICTING' : 'UNKNOWN'
  }
}

function pipelineStatus(status: string | null | undefined): HostedReviewInfo['status'] {
  switch ((status ?? '').toLowerCase()) {
    case 'passed':
    case 'success':
      return 'success'
    case 'failed':
    case 'failure':
    case 'error':
    case 'canceled':
      return 'failure'
    case 'running':
    case 'pending':
    case 'queued':
      return 'pending'
    default:
      return 'neutral'
  }
}

export function parseGitCodeReviewUrl(url: string): { slug: string; number: number } {
  const reference = parseWorkspaceReferenceUrl(url, 'gitcode')
  const slug = gitCodeSlug(
    reference.url!.replace(/^http:/, 'https:').replace(/\/merge_requests\/\d+$/, '')
  )
  if (!slug) {
    throw new Error('Expected a GitCode repository URL.')
  }
  return { slug, number: reference.number }
}

export function gitCodeReviewByUrl(url: string, context: GitCodeRequestContext) {
  const { slug, number } = parseGitCodeReviewUrl(url)
  return gitCodeReviewByNumber(slug, number, context)
}

export async function gitCodeReviewByNumber(
  slug: string,
  number: number,
  context?: GitCodeRequestContext,
  listed?: HostedReviewInfo
) {
  const pr = pull.parse(await gitCodeRequest(`repos/${slug}/pulls/${number}`, undefined, context))
  const details = review(slug, pr)
  if (details.status !== 'neutral') {
    return details
  }
  if (!listed) {
    try {
      const state = details.state === 'open' || details.state === 'draft' ? 'open' : 'all'
      for await (const rows of pullPages(slug, pr.head.ref, state, context)) {
        const row = rows.find((row) => row.number === number)
        if (row) {
          listed = review(slug, row)
          break
        }
      }
    } catch {
      // A failed supplementary status read leaves the exact review usable.
    }
  }
  return listed && details.headSha === listed.headSha
    ? { ...details, status: listed.status }
    : details
}

async function* pullPages(
  slug: string,
  branch: string,
  state: 'all' | 'open',
  context?: GitCodeRequestContext
) {
  for (let page = 1; page <= 10; page++) {
    const rows = z
      .array(pull)
      .parse(
        await gitCodeRequest(
          `repos/${slug}/pulls?head=${encodeURIComponent(branch)}&state=${state}&sort=updated&direction=desc&per_page=100&page=${page}`,
          undefined,
          context
        )
      )
    yield rows
    if (rows.length < 100) {
      return
    }
  }
}

export async function gitCodeForkParent(slug: string, context: GitCodeRequestContext) {
  const repo = z
    .object({
      parent: z.object({ full_name: z.string() }).nullish()
    })
    .parse(await gitCodeRequest(`repos/${slug}`, undefined, context))
  return repo.parent ? gitCodeSlug(`https://gitcode.com/${repo.parent.full_name}`) : null
}

export async function gitCodeBranchReview(
  slug: string,
  input: Pick<ForgeReviewForBranchInput, 'branch' | 'currentHeadOid'> & GitCodeRequestContext,
  sourceSlug = slug
) {
  let previous: HostedReviewInfo | null = null
  for (const state of ['all', 'open'] as const) {
    for await (const rows of pullPages(slug, input.branch, state, input)) {
      for (const pr of rows) {
        if (
          pr.head.ref !== input.branch ||
          (pr.head.repo?.full_path ?? pr.head.repo?.full_name)?.toLowerCase() !== sourceSlug
        ) {
          continue
        }
        let item = review(slug, pr)
        if (item.state === 'open' || item.state === 'draft') {
          item = await gitCodeReviewByNumber(slug, item.number, input, item)
        }
        if (item.state === 'open' || item.state === 'draft') {
          return item
        }
        if (item.state !== 'merged' || item.headSha === input.currentHeadOid) {
          previous ??= item
        }
      }
      if (rows.length < 100) {
        return previous
      }
    }
  }
  throw new Error('GitCode branch lookup exceeded the pagination limit')
}
