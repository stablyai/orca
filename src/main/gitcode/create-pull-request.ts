import { z } from 'zod'
import type {
  CreateHostedReviewInput,
  CreateHostedReviewResult
} from '../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  normalizeHostedReviewBaseRef,
  normalizeHostedReviewHeadRef
} from '../../shared/source-control/hosted-review/hosted-review-refs'
import { HostedReviewApiRequestError } from '../source-control/hosted-review-api-request'
import { gitCodeRequest, type GitCodeRequestContext } from './api-request'

export async function createGitCodeReview(
  source: string,
  target: string,
  input: CreateHostedReviewInput,
  context?: GitCodeRequestContext
): Promise<CreateHostedReviewResult> {
  const base = normalizeHostedReviewBaseRef(input.base)
  const branch = normalizeHostedReviewHeadRef(input.head ?? '')
  const title = input.title.trim()
  if (!branch || !base || !title) {
    return {
      ok: false,
      code: 'validation',
      reason: 'base_head_title_required',
      error: 'Source, target and title are required.'
    }
  }
  try {
    const raw = await gitCodeRequest(
      `repos/${target}/pulls`,
      {
        title,
        base,
        body: input.body ?? '',
        draft: Boolean(input.draft),
        head: source === target ? branch : `${source.split('/')[0]}:${branch}`,
        ...(source === target ? {} : { fork_path: source })
      },
      context
    )
    const response = z
      .object({
        number: z.number().int().positive().optional(),
        iid: z.number().int().positive().optional()
      })
      .parse(raw)
    const number = response.number ?? response.iid
    if (number) {
      return { ok: true, number, url: `https://gitcode.com/${target}/merge_requests/${number}` }
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { ok: false, code: 'validation', error: 'Install the GitCode CLI (gc) on this host.' }
    }
    if (error instanceof HostedReviewApiRequestError) {
      if (error.status === 401 || error.status === 403) {
        return {
          ok: false,
          code: 'auth_required',
          error: 'GitCode denied permission to create a PR.'
        }
      }
      if (error.status === 409) {
        return {
          ok: false,
          code: 'already_exists',
          reason: 'existing_review',
          error: 'GitCode reports an existing pull request.'
        }
      }
      if (error.status && error.status >= 400 && error.status < 500) {
        return {
          ok: false,
          code: 'validation',
          error: `GitCode rejected the pull request (HTTP ${error.status}).`
        }
      }
    }
  }
  return {
    ok: false,
    code: 'unknown_completion',
    reason: 'creation_unconfirmed',
    error: 'Refresh the branch to confirm whether GitCode created the PR.'
  }
}
