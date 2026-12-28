import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { hostedReviewSshConnectionId } from '../source-control/hosted-review-execution-host'
import type {
  CreateHostedReviewInput,
  CreateHostedReviewResult
} from '#shared/source-control/hosted-review/hosted-review-contracts'
import { errorMessage } from '#shared/errors/error-message'
import { HostedReviewApiRequestError } from '../source-control/hosted-review-api-request'
import { hostedReviewCreateErrorText } from '../source-control/hosted-review-create-error-text'
import type { ForgeReviewCreationOptions } from '../source-control/forge-provider'
import { getHostedReviewLocalGitOptions } from '../source-control/hosted-review-git-options'
import {
  EXISTING_PULL_REQUEST,
  UNCONFIRMED_PULL_REQUEST,
  findCreatedPullRequest,
  postPullRequest,
  resolvePullRequestFields,
  withExistingPullRequest,
  type CreatePullRequestFailure
} from '../source-control/rest-pull-request-creation'
import { getGiteaPullRequestForBranch, invalidateGiteaPullRequestScanForRepo } from './client'
import {
  mapGiteaPullRequest,
  type GiteaPullRequestInfo,
  type RawGiteaPullRequest
} from './pull-request-mappers'
import { getGiteaRepoRef, type GiteaLocalGitOptions, type GiteaRepoRef } from './repository-ref'
import { giteaApiUrl, resolveGiteaAuth } from './requests/gitea-request'

/** True when creation would send a token for this repo's host: a scoped ORCA_GITEA_TOKEN or a saved server. */
export async function isGiteaReviewCreationAuthenticated(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: GiteaLocalGitOptions = {}
): Promise<boolean> {
  const repo = await getGiteaRepoRef(repoPath, connectionId, localGitOptions)
  return repo ? (await resolveGiteaAuth(repo)).token !== null : false
}

function encodedRepoPath(repo: GiteaRepoRef): string {
  return `${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`
}

export function classifyCreateError(error: unknown): CreatePullRequestFailure {
  const message = errorMessage(error)
  if (message) {
    console.warn('createGiteaPullRequest failed:', message)
  }
  // Gitea repeats branch names in its errors, and a branch may be called `authentication`.
  const lower = hostedReviewCreateErrorText(message)
  const status = error instanceof HostedReviewApiRequestError ? error.status : null
  if (
    status === 401 ||
    status === 403 ||
    (status === null &&
      (lower.includes('unauthorized') ||
        lower.includes('forbidden') ||
        lower.includes('authentication')))
  ) {
    return {
      ok: false,
      code: 'auth_required',
      error:
        'Create PR failed: Gitea is not authenticated. Next step: connect this Gitea server in Settings > Integrations. You can also set ORCA_GITEA_TOKEN in this environment (on macOS and Linux, in your shell profile), restart Orca, and set the server URL there (or ORCA_GITEA_API_BASE_URL).',
      reason: 'auth_required'
    }
  }
  if (status === 409 || lower.includes('already exists') || lower.includes('already open')) {
    return EXISTING_PULL_REQUEST
  }
  if (error instanceof HostedReviewApiRequestError && error.unconfirmed) {
    return UNCONFIRMED_PULL_REQUEST
  }
  if (status === 400 || status === 422 || lower.includes('validation')) {
    return {
      ok: false,
      code: 'validation',
      error:
        'Create PR failed: Gitea rejected the pull request. Check the base branch and branch state, then try again.',
      reason: 'rejected'
    }
  }
  return {
    ok: false,
    code: 'unknown',
    error: 'Create PR failed: Gitea could not create the pull request. Try again in a moment.',
    reason: 'create_failed'
  }
}

async function findExistingPullRequest(
  repoPath: string,
  head: string,
  connectionId?: string | null,
  options: ForgeReviewCreationOptions = {}
): Promise<GiteaPullRequestInfo | null> {
  // A create attempt may already have mutated the remote; discard pre-POST listings.
  const repo = await getGiteaRepoRef(
    repoPath,
    connectionId,
    getHostedReviewLocalGitOptions(options)
  )
  if (repo) {
    await invalidateGiteaPullRequestScanForRepo(repo)
  }
  return getGiteaPullRequestForBranch(repoPath, head, null, connectionId, options)
}

export async function createGiteaPullRequest(
  repoPath: string,
  input: CreateHostedReviewInput,
  executionHostId: ExecutionHostId,
  options: ForgeReviewCreationOptions = {}
): Promise<CreateHostedReviewResult> {
  if (input.provider !== 'gitea') {
    return {
      ok: false,
      code: 'unsupported_provider',
      error: 'Creating reviews for this provider is not supported yet.',
      reason: 'provider_not_supported'
    }
  }

  // The Gitea REST calls run on this client; only the git reads under them are routed.
  const connectionId = hostedReviewSshConnectionId(executionHostId)

  const repo = await getGiteaRepoRef(
    repoPath,
    connectionId,
    getHostedReviewLocalGitOptions(options)
  )
  if (!repo) {
    return {
      ok: false,
      code: 'unsupported_provider',
      error: 'Creating pull requests requires a Gitea remote.',
      reason: 'unsupported_provider'
    }
  }

  const fields = await resolvePullRequestFields(repoPath, input, connectionId)
  if (!fields.ok) {
    return fields
  }
  const { base, head, title, body } = fields
  // Gitea has no draft field. It marks a draft by the default WIP: or [WIP] title prefix.
  const requestBody = {
    base,
    head,
    title: input.draft && !/^(wip:|\[wip\])/i.test(title) ? `WIP: ${title}` : title,
    body
  }

  const findPullRequest = () => findExistingPullRequest(repoPath, head, connectionId, options)
  try {
    const auth = await resolveGiteaAuth(repo)
    const raw = await postPullRequest<RawGiteaPullRequest>(
      giteaApiUrl(auth.apiBaseUrl, `/repos/${encodedRepoPath(repo)}/pulls`),
      auth.token ? { Authorization: `token ${auth.token}` } : {},
      requestBody,
      // A token never follows a redirect, like every other Gitea request.
      auth.token ? 'error' : 'follow'
    )
    const created = mapGiteaPullRequest(raw, 'neutral')
    if (created) {
      await invalidateGiteaPullRequestScanForRepo(repo)
      return { ok: true, number: created.number, url: created.url }
    }
    return await findCreatedPullRequest(findPullRequest)
  } catch (error) {
    return withExistingPullRequest(classifyCreateError(error), findPullRequest)
  }
}
