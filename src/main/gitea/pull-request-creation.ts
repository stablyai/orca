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
import { errorMessage } from '../../shared/errors/error-message'
import {
  HostedReviewApiRequestError,
  requestHostedReviewJson
} from '../source-control/hosted-review-api-request'
import { hostedReviewCreateErrorText } from '../source-control/hosted-review-create-error-text'
import type { ForgeReviewCreationOptions } from '../source-control/forge-provider'
import { getHostedReviewLocalGitOptions } from '../source-control/hosted-review-git-options'
import { readHostedPullRequestTemplate } from '../source-control/pull-request-template'
import { getGiteaPullRequestForBranch, invalidateGiteaPullRequestScanForRepo } from './client'
import { mapGiteaPullRequest, type RawGiteaPullRequest } from './pull-request-mappers'
import { getGiteaRepoRef, type GiteaLocalGitOptions, type GiteaRepoRef } from './repository-ref'
import { giteaApiUrl, resolveGiteaAuth } from './requests/gitea-request'

const CREATE_REQUEST_TIMEOUT_MS = 60_000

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

export function classifyCreateError(error: unknown): CreateHostedReviewResult {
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
): Promise<{ number: number; url: string } | null> {
  // A create attempt may already have mutated the remote; discard pre-POST listings.
  const repo = await getGiteaRepoRef(
    repoPath,
    connectionId,
    getHostedReviewLocalGitOptions(options)
  )
  if (repo) {
    await invalidateGiteaPullRequestScanForRepo(repo)
  }
  const existing = await getGiteaPullRequestForBranch(repoPath, head, null, connectionId, options)
  return existing ? { number: existing.number, url: existing.url } : null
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
  // Gitea has no draft field. It marks a draft by the default WIP: or [WIP] title prefix.
  const requestBody = {
    base,
    head,
    title: input.draft && !/^(wip:|\[wip\])/i.test(title) ? `WIP: ${title}` : title,
    body
  }

  try {
    const auth = await resolveGiteaAuth(repo)
    const raw = await requestHostedReviewJson<RawGiteaPullRequest>(
      giteaApiUrl(auth.apiBaseUrl, `/repos/${encodedRepoPath(repo)}/pulls`),
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(auth.token ? { Authorization: `token ${auth.token}` } : {})
        },
        // A token never follows a redirect, like every other Gitea request.
        redirect: auth.token ? 'error' : 'follow',
        body: JSON.stringify(requestBody)
      },
      CREATE_REQUEST_TIMEOUT_MS
    )
    const created = mapGiteaPullRequest(raw, 'neutral')
    if (created) {
      await invalidateGiteaPullRequestScanForRepo(repo)
      return { ok: true, number: created.number, url: created.url }
    }
    const found = await findExistingPullRequest(repoPath, head, connectionId, options).catch(
      () => null
    )
    return found
      ? { ok: true, ...found }
      : {
          ok: false,
          code: 'unknown_completion',
          error: 'PR creation may have completed. Refreshing branch review state...',
          reason: 'creation_unconfirmed'
        }
  } catch (error) {
    const classified = classifyCreateError(error)
    if (
      !classified.ok &&
      (classified.code === 'already_exists' || classified.code === 'unknown_completion')
    ) {
      const existing = await findExistingPullRequest(repoPath, head, connectionId, options).catch(
        () => null
      )
      if (existing) {
        return {
          ok: false,
          code: 'already_exists',
          error: 'A pull request already exists for this branch.',
          reason: 'existing_review',
          existingReview: existing
        }
      }
    }
    return classified
  }
}
