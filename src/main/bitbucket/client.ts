import type {
  CheckStatus,
  ProviderCheckSummary
} from '#shared/github/pull-requests/pull-request-types'
import {
  deriveBitbucketBuildStatus,
  summarizeBitbucketBuildStatuses,
  mapBitbucketPullRequest,
  mapBitbucketPullRequestState,
  type BitbucketPullRequestInfo,
  type RawBitbucketBuildStatus,
  type RawBitbucketPullRequest
} from './pull-request-mappers'
import { findOwnedBranchPullRequest } from './branch-pull-request-source'
import { getBitbucketRepoRef, type BitbucketRepoRef } from './repository-ref'
import { shouldHideNonOpenReviewOnDefaultBranch } from '../source-control/repo-default-branch'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../source-control/hosted-review-git-options'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { mainSessionFetch } from '../network/main-session-fetch'
import { authHeaders, getEnvAuthConfig, hasAuth } from './bitbucket-auth-config'
import { accountNameFromUser, fetchBitbucketUserResult } from './user-request'
import {
  getStoredBitbucketCredentialError,
  hasStoredBitbucketCredential,
  loadStoredBitbucketCredential
} from './credential-store'
import { resolveBitbucketAuthConfig, storedAuthConfig } from './resolve-auth'

const REQUEST_TIMEOUT_MS = 5000
// Bounds polling cost for commits with very many statuses.
const MAX_BUILD_STATUS_PAGES = 5
const ALL_PULL_REQUEST_STATES = ['OPEN', 'MERGED', 'DECLINED', 'SUPERSEDED'] as const

export type BitbucketAuthStatus = {
  configured: boolean
  authenticated: boolean
  account: string | null
}

type RequestOptions = {
  searchParams?: Record<string, string | readonly string[]>
  timeoutMs?: number
}

function isStringArray(value: string | readonly string[]): value is readonly string[] {
  return Array.isArray(value)
}

function apiUrl(
  baseUrl: string,
  path: string,
  searchParams?: RequestOptions['searchParams']
): string {
  const base = baseUrl.replace(/\/+$/, '')
  const url = new URL(`${base}${path}`)
  if (searchParams) {
    for (const [key, value] of Object.entries(searchParams)) {
      if (isStringArray(value)) {
        for (const item of value) {
          url.searchParams.append(key, item)
        }
      } else {
        url.searchParams.set(key, value)
      }
    }
  }
  return url.toString()
}

async function requestJson<T>(
  path: string,
  options: RequestOptions = {},
  // Creation preflight must distinguish lookup failure from an absent PR.
  throwOnFailure = false,
  // A stale linked PR may 404 while the branch still has a review.
  notFoundIsNull = false
): Promise<T | null> {
  const config = await resolveBitbucketAuthConfig()
  // Anonymous private-repo 404s must not be mistaken for an absent PR.
  if (!hasAuth(config)) {
    if (throwOnFailure) {
      throw new Error('Bitbucket request failed: no usable credential')
    }
    return null
  }
  try {
    const response = await mainSessionFetch(apiUrl(config.baseUrl, path, options.searchParams), {
      headers: {
        Accept: 'application/json',
        ...authHeaders(config)
      },
      signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS)
    })
    if (!response.ok) {
      await cancelUnreadResponseBody(response)
      if (response.status === 404 && notFoundIsNull) {
        return null
      }
      if (throwOnFailure) {
        throw new Error(`Bitbucket request failed: HTTP ${response.status}`)
      }
      return null
    }
    return (await response.json()) as T
  } catch (error) {
    if (throwOnFailure) {
      throw error
    }
    return null
  }
}

function encodedRepoPath(repo: BitbucketRepoRef): string {
  return `${encodeURIComponent(repo.workspace)}/${encodeURIComponent(repo.repoSlug)}`
}

function allStateFilter(): string {
  return `(${ALL_PULL_REQUEST_STATES.map((state) => `state = "${state}"`).join(' OR ')})`
}

function forkSourceRepo(
  repo: BitbucketRepoRef,
  raw: RawBitbucketPullRequest
): BitbucketRepoRef | null {
  const source = raw.source?.repository?.full_name?.trim()
  const destination =
    raw.destination?.repository?.full_name?.trim() || `${repo.workspace}/${repo.repoSlug}`
  if (!source || source.toLowerCase() === destination.toLowerCase()) {
    return null
  }
  const [workspace, repoSlug] = source.split('/')
  return workspace && repoSlug ? { workspace, repoSlug } : null
}

async function readBuildStatuses(
  repo: BitbucketRepoRef,
  headSha: string,
  sourceBranch: string | undefined
): Promise<{ statuses: RawBitbucketBuildStatus[]; complete: boolean }> {
  const path = `/repositories/${encodedRepoPath(repo)}/commit/${encodeURIComponent(headSha)}/statuses`
  const statuses: RawBitbucketBuildStatus[] = []
  // Other branches can have unrelated builds on the same commit.
  const branchFilter: Record<string, string> = sourceBranch ? { refname: sourceBranch } : {}
  let searchParams: Record<string, string> = { pagelen: '100', ...branchFilter }
  for (let page = 0; page < MAX_BUILD_STATUS_PAGES; page++) {
    const data = await requestJson<{ values?: RawBitbucketBuildStatus[]; next?: string }>(path, {
      searchParams
    })
    if (!data || !Array.isArray(data.values)) {
      break
    }
    statuses.push(...data.values)
    if (!data.next) {
      return { statuses, complete: true }
    }
    // Reuse only the cursor query so credentials never follow a response-supplied host or path.
    const next = URL.parse(data.next)
    if (!next) {
      break
    }
    searchParams = { ...Object.fromEntries(next.searchParams), ...branchFilter }
  }
  return { statuses, complete: false }
}

async function getBuildStatus(
  repo: BitbucketRepoRef,
  raw: RawBitbucketPullRequest
): Promise<{
  status: CheckStatus
  checksSummary?: ProviderCheckSummary
}> {
  const headSha = raw.source?.commit?.hash?.trim()
  if (!headSha) {
    return { status: 'neutral' }
  }
  const sourceBranch = raw.source?.branch?.name
  const fork = forkSourceRepo(repo, raw)
  // CI for a fork's PR may post to either repository.
  const [destination, source] = await Promise.all([
    readBuildStatuses(repo, headSha, sourceBranch),
    fork ? readBuildStatuses(fork, headSha, sourceBranch) : null
  ])
  const statuses = [...destination.statuses, ...(source?.statuses ?? [])]
  const status = deriveBitbucketBuildStatus(statuses)
  // A fork the token cannot read must not hide the destination's result.
  const sourceSettled = !source || source.complete || source.statuses.length === 0
  if (destination.complete && sourceSettled) {
    return { status, checksSummary: summarizeBitbucketBuildStatuses(statuses) }
  }
  // Unread pages may contain failing checks, so a successful prefix is not a green build.
  return { status: status === 'success' ? 'neutral' : status }
}

async function normalizePullRequest(
  repo: BitbucketRepoRef,
  raw: RawBitbucketPullRequest
): Promise<BitbucketPullRequestInfo | null> {
  const { status, checksSummary } = await getBuildStatus(repo, raw)
  return mapBitbucketPullRequest(raw, status, checksSummary)
}

// Avoid keychain prompts: validate stored credentials only when the secret is already cached.
export async function getBitbucketAuthStatus(): Promise<BitbucketAuthStatus> {
  const env = getEnvAuthConfig()
  if (hasAuth(env)) {
    const result = await fetchBitbucketUserResult(env)
    return {
      configured: true,
      // An unreachable host does not prove the credential is invalid.
      authenticated: result.ok || result.reason === 'unreachable',
      account: result.ok ? accountNameFromUser(result.user) : null
    }
  }
  const { metadata, secret: cached } = await loadStoredBitbucketCredential()
  if (metadata && (await hasStoredBitbucketCredential())) {
    if (getStoredBitbucketCredentialError()) {
      return { configured: true, authenticated: false, account: metadata.account }
    }
    if (!cached) {
      return { configured: true, authenticated: true, account: metadata.account }
    }
    const result = await fetchBitbucketUserResult(storedAuthConfig(metadata, cached))
    return {
      configured: true,
      authenticated: result.ok || result.reason === 'unreachable',
      account: (result.ok ? accountNameFromUser(result.user) : null) ?? metadata.account
    }
  }
  return { configured: false, authenticated: false, account: null }
}

export async function getBitbucketPullRequest(
  repoPath: string,
  prNumber: number,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<BitbucketPullRequestInfo | null> {
  const repo = await getBitbucketRepoRef(
    repoPath,
    connectionId,
    getHostedReviewLocalGitOptions(options)
  )
  if (!repo) {
    return null
  }
  const raw = await requestJson<RawBitbucketPullRequest>(
    `/repositories/${encodedRepoPath(repo)}/pullrequests/${encodeURIComponent(String(prNumber))}`
  )
  return raw ? normalizePullRequest(repo, raw) : null
}

export async function getBitbucketPullRequestForBranch(
  repoPath: string,
  branch: string,
  linkedPRNumber?: number | null,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {},
  throwOnFailure = false
): Promise<BitbucketPullRequestInfo | null> {
  const branchName = branch.replace(/^refs\/heads\//, '')
  if (!branchName && linkedPRNumber == null) {
    return null
  }

  const localGitOptions = getHostedReviewLocalGitOptions(options)
  const repo = await getBitbucketRepoRef(repoPath, connectionId, localGitOptions)
  if (!repo) {
    return null
  }

  if (typeof linkedPRNumber === 'number') {
    const raw = await requestJson<RawBitbucketPullRequest>(
      `/repositories/${encodedRepoPath(repo)}/pullrequests/${encodeURIComponent(String(linkedPRNumber))}`,
      {},
      throwOnFailure,
      true
    )
    if (raw) {
      return normalizePullRequest(repo, raw)
    }
  }

  if (branchName) {
    const readNewest = async (sourceFilters: readonly string[], pageLength: number) => {
      const query = [...sourceFilters, allStateFilter()].join(' AND ')
      const list = await requestJson<{ values?: RawBitbucketPullRequest[] }>(
        `/repositories/${encodedRepoPath(repo)}/pullrequests`,
        {
          searchParams: {
            pagelen: String(pageLength),
            sort: '-updated_on',
            q: query,
            state: ALL_PULL_REQUEST_STATES
          }
        },
        throwOnFailure
      )
      return list?.values ?? []
    }
    const raw = await findOwnedBranchPullRequest(readNewest, {
      repoPath,
      branchName,
      connectionId,
      localGitOptions
    })
    if (raw) {
      const state = mapBitbucketPullRequestState(raw.state)
      // Exclude implicit merged matches so they cannot block a new PR on the branch.
      const isMergedImplicitMatch = state === 'merged'
      const hideOnDefaultBranch = await shouldHideNonOpenReviewOnDefaultBranch({
        state,
        reviewNumber: raw.id ?? null,
        linkedReviewNumber: linkedPRNumber,
        branchName,
        repoPath,
        connectionId,
        localGitOptions
      })
      if (!isMergedImplicitMatch && !hideOnDefaultBranch) {
        if (raw.isUnverifiedFork) {
          if (throwOnFailure) {
            throw new Error('Cannot establish the branch review source')
          }
          return null
        }
        return normalizePullRequest(repo, raw)
      }
    }
  }

  return null
}

/** Preserve lookup failures so creation preflight can report review state as unavailable. */
export function getBitbucketPullRequestForBranchOrThrow(
  repoPath: string,
  branch: string,
  linkedPRNumber?: number | null,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<BitbucketPullRequestInfo | null> {
  return getBitbucketPullRequestForBranch(
    repoPath,
    branch,
    linkedPRNumber,
    connectionId,
    options,
    true
  )
}

export async function getBitbucketRepoSlug(
  repoPath: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<BitbucketRepoRef | null> {
  return getBitbucketRepoRef(repoPath, connectionId, getHostedReviewLocalGitOptions(options))
}
