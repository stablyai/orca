import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import { hostedReviewSshConnectionId } from '../source-control/hosted-review-execution-host'
import type {
  CreateHostedReviewInput,
  CreateHostedReviewResult
} from '../../shared/source-control/hosted-review/hosted-review-contracts'
import { errorMessage } from '../../shared/errors/error-message'
import { HostedReviewApiRequestError } from '../source-control/hosted-review-api-request'
import {
  EXISTING_PULL_REQUEST,
  UNCONFIRMED_PULL_REQUEST,
  findCreatedPullRequest,
  postPullRequest,
  resolvePullRequestFields,
  withExistingPullRequest,
  type CreatePullRequestFailure
} from '../source-control/rest-pull-request-creation'
import { authHeaders, getEnvAuthConfig, hasAuth } from './bitbucket-auth-config'
import { resolveBitbucketAuthConfig } from './resolve-auth'
import { hasStoredBitbucketCredential } from './credential-store'
import { getBitbucketPullRequestForBranch } from './client'
import { mapBitbucketPullRequest, type RawBitbucketPullRequest } from './pull-request-mappers'
import { getBitbucketRepoRef, type BitbucketRepoRef } from './repository-ref'
import type { HostedReviewExecutionOptions } from '../source-control/hosted-review-git-options'
import { getHostedReviewLocalGitOptions } from '../source-control/hosted-review-git-options'

// Sidebar eligibility must avoid keychain prompts; creation validates the actual credential.
export async function isBitbucketReviewCreationAuthenticated(): Promise<boolean> {
  return hasAuth(getEnvAuthConfig()) || (await hasStoredBitbucketCredential())
}

function encodedRepoPath(repo: BitbucketRepoRef): string {
  return `${encodeURIComponent(repo.workspace)}/${encodeURIComponent(repo.repoSlug)}`
}

function classifyCreateError(error: unknown): CreatePullRequestFailure {
  const message = errorMessage(error)
  if (message) {
    console.warn('createBitbucketPullRequest failed:', message)
  }
  const lower = message.toLowerCase()
  const status = error instanceof HostedReviewApiRequestError ? error.status : null
  if (status === 401 || status === 403 || (status === null && lower.includes('unauthorized'))) {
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
    return EXISTING_PULL_REQUEST
  }
  if (error instanceof HostedReviewApiRequestError && error.unconfirmed) {
    return UNCONFIRMED_PULL_REQUEST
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

export async function createBitbucketPullRequest(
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

  const fields = await resolvePullRequestFields(repoPath, input, connectionId)
  if (!fields.ok) {
    return fields
  }
  const { base, head, title, body } = fields
  // Ignore saved draft defaults because Bitbucket's composer has no control to clear them.
  const requestBody = {
    title,
    description: body,
    source: { branch: { name: head } },
    destination: { branch: { name: base } }
  }

  const findPullRequest = () =>
    getBitbucketPullRequestForBranch(repoPath, head, null, connectionId, options)
  try {
    const raw = await postPullRequest<RawBitbucketPullRequest>(
      new URL(
        `${config.baseUrl.replace(/\/+$/, '')}/repositories/${encodedRepoPath(repo)}/pullrequests`
      ),
      authHeaders(config),
      requestBody
    )
    const created = mapBitbucketPullRequest(raw, 'neutral')
    if (created) {
      return { ok: true, number: created.number, url: created.url }
    }
    return await findCreatedPullRequest(findPullRequest)
  } catch (error) {
    return withExistingPullRequest(classifyCreateError(error), error, findPullRequest)
  }
}
