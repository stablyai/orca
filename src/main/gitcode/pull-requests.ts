import { getWorkspaceAttachmentUrlScope } from '../../shared/workspace-attachments/workspace-attachment-normalization'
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

export function gitCodeReviewByUrl(url: string, context: GitCodeRequestContext) {
  const reference = parseWorkspaceReferenceUrl(url, 'gitcode')
  const slug = gitCodeSlug(getWorkspaceAttachmentUrlScope(reference).replace(/^http:/, 'https:'))
  if (!slug) {
    throw new Error('Expected a GitCode repository URL.')
  }
  return gitCodeReviewByNumber(slug, reference.number, context)
}

export async function gitCodeReviewByNumber(
  slug: string,
  number: number,
  context?: GitCodeRequestContext
) {
  return review(
    slug,
    pull.parse(await gitCodeRequest(`repos/${slug}/pulls/${number}`, undefined, context))
  )
}

export async function gitCodeBranchReview(
  slug: string,
  input: Pick<ForgeReviewForBranchInput, 'branch' | 'currentHeadOid'> & GitCodeRequestContext,
  sourceSlug = slug
) {
  const headQuery = encodeURIComponent(input.branch)
  let previous: HostedReviewInfo | null = null
  for (const state of ['all', 'open']) {
    for (let page = 1; page <= 10; page++) {
      const rows = z
        .array(pull)
        .parse(
          await gitCodeRequest(
            `repos/${slug}/pulls?head=${headQuery}&state=${state}&sort=updated&direction=desc&per_page=100&page=${page}`,
            undefined,
            input
          )
        )
      for (const pr of rows) {
        if (
          pr.head.ref !== input.branch ||
          (pr.head.repo?.full_path ?? pr.head.repo?.full_name)?.toLowerCase() !== sourceSlug
        ) {
          continue
        }
        let item = review(slug, pr)
        if (item.state === 'open' || item.state === 'draft') {
          const details = await gitCodeReviewByNumber(slug, item.number, input)
          item = {
            ...details,
            status:
              details.status === 'neutral' && details.headSha === item.headSha
                ? item.status
                : details.status
          }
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
