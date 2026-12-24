import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import { hostedReviewSshConnectionId } from '../source-control/hosted-review-execution-host'
import type {
  CreateHostedReviewInput,
  CreateHostedReviewResult
} from '../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  normalizeHostedReviewBaseRef,
  normalizeHostedReviewHeadRef
} from '../../shared/source-control/hosted-review/hosted-review-refs'
import {
  HostedReviewApiRequestError,
  requestHostedReviewJson
} from '../source-control/hosted-review-api-request'
import { readHostedPullRequestTemplate } from '../source-control/pull-request-template'
import { authHeaders, getEnvAuthConfig, hasAuth } from './bitbucket-auth-config'
import { resolveBitbucketAuthConfig } from './resolve-auth'
import { hasStoredBitbucketCredential } from './credential-store'
import { getBitbucketPullRequestForBranch } from './client'
import { mapBitbucketPullRequest, type RawBitbucketPullRequest } from './pull-request-mappers'
import { getBitbucketRepoRef, type BitbucketRepoRef } from './repository-ref'
import type { HostedReviewExecutionOptions } from '../source-control/hosted-review-git-options'
import { getHostedReviewLocalGitOptions } from '../source-control/hosted-review-git-options'
import {
  assertBitbucketDraftCreationBudget,
  boundBitbucketDraftCreation
} from './draft-creation-budget'
import {
  reconcileBitbucketDraftCreation,
  verifyExistingBitbucketDraft
} from './draft-pull-request-recovery'

const CREATE_REQUEST_TIMEOUT_MS = 60_000

// Sidebar eligibility must avoid keychain prompts; creation validates the actual credential.
export async function isBitbucketReviewCreationAuthenticated(): Promise<boolean> {
  return hasAuth(getEnvAuthConfig()) || (await hasStoredBitbucketCredential())
}

function encodedRepoPath(repo: BitbucketRepoRef): string {
  return `${encodeURIComponent(repo.workspace)}/${encodeURIComponent(repo.repoSlug)}`
}

function apiErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function classifyCreateError(error: unknown): CreateHostedReviewResult {
  const message = apiErrorMessage(error)
  if (message) {
    console.warn('createBitbucketPullRequest failed:', message)
  }
  const lower = message.toLowerCase()
  const status = error instanceof HostedReviewApiRequestError ? error.status : null
  if (status === 401 || status === 403 || lower.includes('unauthorized')) {
    return {
      ok: false,
      code: 'auth_required',
      error:
        'Create PR failed: Bitbucket is not authenticated. Next step: connect Bitbucket in Settings > Integrations, or set ORCA_BITBUCKET_* in this environment.',
      reason: 'auth_required'
    }
  }
  // Duplicate branches return HTTP 400, so inspect the message.
  if (lower.includes('already exists') || lower.includes('already a pull request')) {
    return {
      ok: false,
      code: 'already_exists',
      error: 'A pull request already exists for this branch.',
      reason: 'existing_review'
    }
  }
  if (error instanceof HostedReviewApiRequestError && error.unconfirmed) {
    return {
      ok: false,
      code: 'unknown_completion',
      error: 'PR creation may have completed. Refreshing branch review state...',
      reason: 'creation_unconfirmed'
    }
  }
  if (status === 400 || status === 422) {
    return {
      ok: false,
      code: 'validation',
      error:
        'Create PR failed: Bitbucket rejected the pull request. Check the base branch and branch state, then try again.',
      reason: 'rejected'
    }
  }
  if (status === 404) {
    return {
      ok: false,
      code: 'validation',
      error:
        'Create PR failed: Bitbucket could not find the repository. Check that the credential has write access to it.',
      reason: 'repository_not_found'
    }
  }
  return {
    ok: false,
    code: 'unknown',
    error: 'Create PR failed: Bitbucket could not create the pull request. Try again in a moment.',
    reason: 'create_failed'
  }
}

async function findExistingPullRequest(
  repoPath: string,
  head: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
) {
  const existing = await getBitbucketPullRequestForBranch(
    repoPath,
    head,
    null,
    connectionId,
    options
  )
  return existing
}

function confirmedCreationResult(
  review: { number: number; url: string; state: string },
  draft: boolean
): CreateHostedReviewResult {
  if (draft && review.state !== 'draft') {
    return {
      ok: false,
      code: 'unknown_completion',
      error: `Bitbucket did not confirm a draft pull request. Check ${review.url} before trying again.`
    }
  }
  return { ok: true, number: review.number, url: review.url }
}

async function createBitbucketPullRequestInternal(
  repoPath: string,
  input: CreateHostedReviewInput,
  executionHostId: ExecutionHostId,
  options: HostedReviewExecutionOptions = {}
): Promise<CreateHostedReviewResult> {
  if (input.provider !== 'bitbucket') {
    return {
      ok: false,
      code: 'unsupported_provider',
      error: 'Creating reviews for this provider is not supported yet.',
      reason: 'provider_not_supported'
    }
  }

  // The Bitbucket REST calls run on this client; only the git reads under them are routed.
  const connectionId = hostedReviewSshConnectionId(executionHostId)

  const config = await resolveBitbucketAuthConfig()
  if (!hasAuth(config)) {
    return {
      ok: false,
      code: 'auth_required',
      error:
        'Create PR failed: Bitbucket is not connected. Next step: connect Bitbucket in Settings > Integrations.',
      reason: 'auth_required'
    }
  }

  const repo = await getBitbucketRepoRef(
    repoPath,
    connectionId,
    getHostedReviewLocalGitOptions(options)
  )
  if (!repo) {
    return {
      ok: false,
      code: 'unsupported_provider',
      error: 'Creating pull requests requires a Bitbucket remote.',
      reason: 'unsupported_provider'
    }
  }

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
  const description =
    input.useTemplate && !input.body?.trim()
      ? await readHostedPullRequestTemplate(repoPath, connectionId)
      : (input.body ?? '')
  const requestBody = {
    title,
    description,
    draft: input.draft === true,
    source: { branch: { name: head } },
    destination: { branch: { name: base } }
  }

  try {
    assertBitbucketDraftCreationBudget(options)
    const raw = await requestHostedReviewJson<RawBitbucketPullRequest>(
      new URL(
        `${config.baseUrl.replace(/\/+$/, '')}/repositories/${encodedRepoPath(repo)}/pullrequests`
      ),
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...authHeaders(config)
        },
        body: JSON.stringify(requestBody)
      },
      options.bitbucketDraftDeadline === undefined
        ? CREATE_REQUEST_TIMEOUT_MS
        : Math.min(
            CREATE_REQUEST_TIMEOUT_MS,
            Math.max(1, options.bitbucketDraftDeadline - Date.now())
          )
    )
    const created = raw && mapBitbucketPullRequest(raw, 'neutral')
    if (created && !(input.draft && raw.draft == null)) {
      return confirmedCreationResult(created, input.draft === true)
    }
    if (input.draft) {
      assertBitbucketDraftCreationBudget(options)
      return await reconcileBitbucketDraftCreation(
        config,
        repo,
        head,
        base,
        raw,
        () => findExistingPullRequest(repoPath, head, connectionId, options),
        options.bitbucketDraftDeadline
      )
    }
    const found = await findExistingPullRequest(repoPath, head, connectionId, options).catch(
      () => null
    )
    return found
      ? confirmedCreationResult(found, false)
      : {
          ok: false,
          code: 'unknown_completion',
          error: 'PR creation may have completed. Refreshing branch review state...',
          reason: 'creation_unconfirmed'
        }
  } catch (error) {
    const classified = classifyCreateError(error)
    if (!classified.ok && input.draft && classified.code === 'unknown_completion') {
      if (
        options.bitbucketDraftDeadline !== undefined &&
        Date.now() >= options.bitbucketDraftDeadline
      ) {
        return classified
      }
      return reconcileBitbucketDraftCreation(
        config,
        repo,
        head,
        base,
        undefined,
        () => findExistingPullRequest(repoPath, head, connectionId, options),
        options.bitbucketDraftDeadline
      )
    }
    if (
      !classified.ok &&
      (classified.code === 'already_exists' || classified.code === 'unknown_completion')
    ) {
      const existing = await findExistingPullRequest(repoPath, head, connectionId, options).catch(
        () => null
      )
      if (existing) {
        if (input.draft) {
          return verifyExistingBitbucketDraft(
            config,
            repo,
            head,
            base,
            existing,
            options.bitbucketDraftDeadline
          )
        }
        return {
          ok: false,
          code: 'already_exists',
          error: 'A pull request already exists for this branch.',
          reason: 'existing_review',
          existingReview: {
            number: existing.number,
            url: existing.url,
            ...(input.draft ? { state: existing.state } : {})
          }
        }
      }
    }
    return classified
  }
}

export const createBitbucketPullRequest = boundBitbucketDraftCreation(
  createBitbucketPullRequestInternal
)
