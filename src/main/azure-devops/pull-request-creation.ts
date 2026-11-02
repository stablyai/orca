import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import { hostedReviewSshConnectionId } from '../source-control/hosted-review-execution-host'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../source-control/hosted-review-git-options'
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
import {
  getAzCliAzureDevOpsAccessToken,
  isEntraEligibleAzureDevOpsBaseUrl
} from './az-cli-access-token'
import {
  AZURE_DEVOPS_MAX_REQUEST_ATTEMPTS,
  azureDevOpsApiVersionForOrigin,
  azureDevOpsTokenConfigured,
  getAzureDevOpsAuthConfig,
  normalizeAzureDevOpsApiBaseUrl,
  recordAzureDevOpsApiVersionRejection,
  resolveAzureDevOpsAuthHeaders,
  resolveAzureDevOpsGitApiBaseUrl
} from './azure-devops-api-request'
import { getAzureDevOpsPullRequestForBranch } from './client'
import { mapAzureDevOpsPullRequest, type RawAzureDevOpsPullRequest } from './pull-request-mappers'
import { getRepository } from './repository-lookup'
import { getAzureDevOpsRepoRef, type AzureDevOpsRepoRef } from './repository-ref'

/**
 * A configured env token always authenticates. Otherwise hosted Azure DevOps
 * accepts the az CLI's Entra login; on-prem servers require the token.
 */
export async function isAzureDevOpsReviewCreationAuthenticated(
  repoPath: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<boolean> {
  const config = getAzureDevOpsAuthConfig()
  if (azureDevOpsTokenConfigured(config)) {
    return true
  }
  const baseUrl = config.apiBaseUrl
    ? normalizeAzureDevOpsApiBaseUrl(config.apiBaseUrl)
    : (await getAzureDevOpsRepoRef(repoPath, connectionId, getHostedReviewLocalGitOptions(options)))
        ?.apiBaseUrl
  if (!baseUrl || !isEntraEligibleAzureDevOpsBaseUrl(baseUrl)) {
    return false
  }
  return (await getAzCliAzureDevOpsAccessToken()) !== null
}

function apiUrl(repo: AzureDevOpsRepoRef, path: string): URL {
  const baseUrl = resolveAzureDevOpsGitApiBaseUrl(repo)
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}${path}`)
  url.searchParams.set('api-version', azureDevOpsApiVersionForOrigin(url.origin))
  return url
}

// Version rejections precede PR creation, so retrying them is safe.
async function requestCreatePullRequest(
  repo: AzureDevOpsRepoRef,
  path: string,
  authHeaders: Record<string, string>,
  requestBody: object
): Promise<RawAzureDevOpsPullRequest> {
  for (let attempt = 1; ; attempt++) {
    const url = apiUrl(repo, path)
    try {
      return await postPullRequest<RawAzureDevOpsPullRequest>(url, authHeaders, requestBody)
    } catch (error) {
      if (
        attempt >= AZURE_DEVOPS_MAX_REQUEST_ATTEMPTS ||
        !(error instanceof HostedReviewApiRequestError) ||
        !recordAzureDevOpsApiVersionRejection(url, error.status, error.message)
      ) {
        throw error
      }
    }
  }
}

function encodePathSegment(value: string): string {
  return encodeURIComponent(value)
}

function azureBranchRef(branch: string): string {
  return `refs/heads/${branch.replace(/^refs\/heads\//, '')}`
}

function classifyCreateError(error: unknown): CreatePullRequestFailure {
  const message = errorMessage(error)
  if (message) {
    console.warn('createAzureDevOpsPullRequest failed:', message)
  }
  const lower = message.toLowerCase()
  const status = error instanceof HostedReviewApiRequestError ? error.status : null
  if (
    status === 401 ||
    status === 403 ||
    lower.includes('unauthorized') ||
    lower.includes('forbidden') ||
    lower.includes('authentication')
  ) {
    return {
      ok: false,
      code: 'auth_required',
      error:
        'Create PR failed: Azure DevOps is not authenticated. Next step: run az login or set ORCA_AZURE_DEVOPS_TOKEN in this environment (and ORCA_AZURE_DEVOPS_API_BASE_URL for self-hosted servers).',
      reason: 'auth_required'
    }
  }
  if (status === 409 || lower.includes('already exists') || lower.includes('active pull request')) {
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
        'Create PR failed: Azure DevOps rejected the pull request. Check the base branch and branch state, then try again.',
      reason: 'rejected'
    }
  }
  return {
    ok: false,
    code: 'unknown',
    error:
      'Create PR failed: Azure DevOps could not create the pull request. Try again in a moment.',
    reason: 'create_failed'
  }
}

export async function createAzureDevOpsPullRequest(
  repoPath: string,
  input: CreateHostedReviewInput,
  executionHostId: ExecutionHostId,
  options: HostedReviewExecutionOptions = {}
): Promise<CreateHostedReviewResult> {
  if (input.provider !== 'azure-devops') {
    return {
      ok: false,
      code: 'unsupported_provider',
      error: 'Creating reviews for this provider is not supported yet.',
      reason: 'provider_not_supported'
    }
  }

  // The Azure DevOps REST calls run on this client; only the git reads under them are routed.
  const connectionId = hostedReviewSshConnectionId(executionHostId)

  const repo = await getAzureDevOpsRepoRef(
    repoPath,
    connectionId,
    getHostedReviewLocalGitOptions(options)
  )
  if (!repo) {
    return {
      ok: false,
      code: 'unsupported_provider',
      error: 'Creating pull requests requires an Azure DevOps remote.',
      reason: 'unsupported_provider'
    }
  }

  const fields = await resolvePullRequestFields(repoPath, input, connectionId)
  if (!fields.ok) {
    return fields
  }
  const { base, head, title, body } = fields
  const requestBody = {
    sourceRefName: azureBranchRef(head),
    targetRefName: azureBranchRef(base),
    title,
    description: body,
    ...(input.draft ? { isDraft: true } : {})
  }

  const findPullRequest = () =>
    getAzureDevOpsPullRequestForBranch(repoPath, head, null, connectionId, options)
  try {
    const raw = await requestCreatePullRequest(
      repo,
      `/_apis/git/repositories/${encodePathSegment(repo.repository)}/pullRequests`,
      await resolveAzureDevOpsAuthHeaders(resolveAzureDevOpsGitApiBaseUrl(repo)),
      requestBody
    )
    // The API host may not serve web pages, so ask the server for the repository's own link.
    const { webBaseUrl } = raw._links?.web?.href ? repo : await getRepository(repo)
    const created = mapAzureDevOpsPullRequest(raw, 'neutral', webBaseUrl)
    if (created) {
      return { ok: true, number: created.number, url: created.url }
    }
    return await findCreatedPullRequest(findPullRequest)
  } catch (error) {
    return withExistingPullRequest(classifyCreateError(error), findPullRequest)
  }
}
