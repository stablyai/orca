import type {
  CreateHostedReviewInput,
  CreateHostedReviewResult
} from '#shared/source-control/hosted-review/hosted-review-contracts'
import {
  normalizeHostedReviewBaseRef,
  normalizeHostedReviewHeadRef
} from '#shared/source-control/hosted-review/hosted-review-refs'
import { requestHostedReviewJson } from './hosted-review-api-request'
import { apiServerReason, withServerReason } from './hosted-review-server-reason'
import { readHostedPullRequestTemplate } from './pull-request-template'

// The steps Azure DevOps, Bitbucket and Gitea share; each keeps its own sign-in, request and error rules.

export type CreatePullRequestFailure = Extract<CreateHostedReviewResult, { ok: false }>

const CREATE_REQUEST_TIMEOUT_MS = 60_000

export const EXISTING_PULL_REQUEST: CreatePullRequestFailure = {
  ok: false,
  code: 'already_exists',
  error: 'A pull request already exists for this branch.',
  reason: 'existing_review'
}

export const UNCONFIRMED_PULL_REQUEST: CreatePullRequestFailure = {
  ok: false,
  code: 'unknown_completion',
  error: 'PR creation may have completed. Refreshing branch review state...',
  reason: 'creation_unconfirmed'
}

type PullRequestFields = { ok: true; base: string; head: string; title: string; body: string }

export async function resolvePullRequestFields(
  repoPath: string,
  input: CreateHostedReviewInput,
  connectionId: string | null
): Promise<PullRequestFields | CreatePullRequestFailure> {
  const base = normalizeHostedReviewBaseRef(input.base)
  const head = input.head ? normalizeHostedReviewHeadRef(input.head) : ''
  const title = input.title.trim()
  if (!base || !head || !title) {
    return {
      ok: false,
      code: 'validation',
      error: 'Create PR failed: base branch, head branch, and title are required.',
      reason: 'base_head_title_required'
    }
  }
  if (head === base) {
    return {
      ok: false,
      code: 'validation',
      error: 'Create PR failed: choose a different base branch before creating a pull request.',
      reason: 'same_base_branch'
    }
  }
  const body =
    input.useTemplate && !input.body?.trim()
      ? await readHostedPullRequestTemplate(repoPath, connectionId)
      : (input.body ?? '')
  return { ok: true, base, head, title, body }
}

export function postPullRequest<T>(
  url: URL,
  authHeaders: Record<string, string>,
  requestBody: object
): Promise<T> {
  return requestHostedReviewJson<T>(
    url,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...authHeaders
      },
      body: JSON.stringify(requestBody)
    },
    CREATE_REQUEST_TIMEOUT_MS
  )
}

type FoundPullRequest = { number: number; url: string }
type FindPullRequest = () => Promise<FoundPullRequest | null>

async function findNumberAndUrl(
  findPullRequest: FindPullRequest
): Promise<FoundPullRequest | null> {
  const found = await findPullRequest().catch(() => null)
  return found && { number: found.number, url: found.url }
}

/** For a create whose reply named no pull request: the branch may show the one it made. */
export async function findCreatedPullRequest(
  findPullRequest: FindPullRequest
): Promise<CreateHostedReviewResult> {
  const found = await findNumberAndUrl(findPullRequest)
  return found ? { ok: true, ...found } : UNCONFIRMED_PULL_REQUEST
}

/** Links the branch's pull request to a failure that says, or may mean, there is one; any other gets the server's reason. */
export async function withExistingPullRequest(
  failure: CreatePullRequestFailure,
  error: unknown,
  findPullRequest: FindPullRequest
): Promise<CreateHostedReviewResult> {
  if (failure.code !== 'already_exists' && failure.code !== 'unknown_completion') {
    return withServerReason(failure, 'PR', apiServerReason(error))
  }
  const existingReview = await findNumberAndUrl(findPullRequest)
  return existingReview ? { ...EXISTING_PULL_REQUEST, existingReview } : failure
}
