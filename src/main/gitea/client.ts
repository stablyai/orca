import {
  deriveGiteaCommitStatus,
  mapGiteaPullRequest,
  type GiteaPullRequestInfo,
  type RawGiteaCombinedStatus,
  type RawGiteaPullRequest
} from './pull-request-mappers'
import { matchesBranch } from './pull-request-head-ownership'
import {
  findVisibleBranchPullRequest,
  type BranchLookupOptions
} from './branch-pull-request-visibility'
import { getGiteaRepoRef, type GiteaRepoRef } from './repository-ref'
import { invalidateGiteaPullRequestScan, scanGiteaPullRequests } from './pull-request-scan-cache'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../source-control/hosted-review-git-options'
import { requestJsonAtBase, requestJsonPageAtBase, type GiteaRequestOptions } from './api-request'
import {
  getGiteaAuthSnapshot,
  giteaApiBaseUrlForRepo,
  giteaAuthHeadersForBaseUrl,
  type GiteaAuthConfig
} from './auth-config'

export { giteaAuthHeadersForBaseUrl }

// Forgejo may spend several seconds loading reviewers for one pulls page.
const PULL_REQUEST_LIST_TIMEOUT_MS = 15_000
const PULL_REQUEST_PAGE_LIMIT = 50
const MAX_PULL_REQUEST_PAGES = 5

type GiteaAuthStatus = {
  configured: boolean
  authenticated: boolean
  account: string | null
  baseUrl: string | null
  baseUrlFromEnv?: boolean
  tokenConfigured: boolean
  /** The login shell was still starting, so its exports are missing here: ask again. */
  loginShellPending?: boolean
}

function encodedRepoPath(repo: GiteaRepoRef): string {
  return `${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`
}

function giteaPullRequestScanKey(repo: GiteaRepoRef, baseUrl: string): string {
  return `${baseUrl}/${encodedRepoPath(repo)}`
}

/** Invalidate after creation so card refreshes cannot reuse a cached miss. */
export async function invalidateGiteaPullRequestScanForRepo(repo: GiteaRepoRef): Promise<void> {
  const repoKey = giteaPullRequestScanKey(repo, await giteaApiBaseUrlForRepo(repo))
  invalidateGiteaPullRequestScan(repoKey)
  invalidateGiteaPullRequestScan(`${repoKey}::strict`)
}

async function getCommitStatus(
  repo: GiteaRepoRef,
  auth: GiteaResolvedAuth,
  headSha: string | undefined
): Promise<ReturnType<typeof deriveGiteaCommitStatus>> {
  if (!headSha) {
    return 'neutral'
  }
  const data = await requestJsonAtBase<RawGiteaCombinedStatus>(
    await giteaApiBaseUrlForRepo(repo),
    `/repos/${encodedRepoPath(repo)}/commits/${encodeURIComponent(headSha)}/status`
  )
  return deriveGiteaCommitStatus(data)
}

async function normalizePullRequest(
  repo: GiteaRepoRef,
  auth: GiteaResolvedAuth,
  raw: RawGiteaPullRequest
): Promise<GiteaPullRequestInfo | null> {
  const status = await getCommitStatus(repo, auth, raw.head?.sha?.trim())
  return mapGiteaPullRequest(raw, status)
}

async function readPullRequests(
  auth: GiteaResolvedAuth,
  pullsPath: string,
  searchParams: NonNullable<GiteaRequestOptions['searchParams']>
): Promise<RawGiteaPullRequest[]> {
  const list = await requestJsonAtBase<RawGiteaPullRequest[]>(
    auth.apiBaseUrl,
    pullsPath,
    { searchParams, timeoutMs: PULL_REQUEST_LIST_TIMEOUT_MS, token: auth.token },
    true
  )
  if (!Array.isArray(list)) {
    throw new Error('Gitea returned an invalid pull request list')
  }
  return list
}

async function findPullRequestByHead(
  auth: GiteaResolvedAuth,
  pullsPath: string,
  branch: string
): Promise<RawGiteaPullRequest | null | undefined> {
  const list = await readPullRequests(auth, pullsPath, {
    head: branch,
    state: 'all',
    sort: 'recentupdate',
    limit: 1
  })
  // Servers without the filter ignore `head`. An empty list is authoritative either way.
  const first = list[0]
  // A recent comment on an old merge can push the open PR past the one-item limit.
  if (first?.merged) {
    return undefined
  }
  return first === undefined ? null : matchesBranch(first, branch) ? first : undefined
}

export async function getGiteaAuthStatus(): Promise<GiteaAuthStatus> {
  const { config, firstRun } = await getGiteaAuthSnapshot()
  const status = await probeGiteaAuth(config)
  return firstRun ? { ...status, loginShellPending: true } : status
}

async function probeGiteaAuth(config: GiteaAuthConfig): Promise<GiteaAuthStatus> {
  const tokenConfigured = config.token !== null
  const baseUrlFromEnv = config.apiBaseUrlFromEnv === true
  if (!config.apiBaseUrl) {
    // A token without a server URL is never sent, so only saved servers can authenticate.
    const saved = await savedServerAuthStatus()
    return saved.configured
      ? { ...saved, baseUrlFromEnv }
      : { ...saved, baseUrlFromEnv, tokenConfigured }
  }
  if (!tokenConfigured) {
    const version = await requestJsonAtBase<{ version?: string }>(config.apiBaseUrl, '/version', {
      timeoutMs: 4000,
      authConfig: config
    })
    return {
      configured: version !== null,
      authenticated: false,
      account: null,
      baseUrl: config.apiBaseUrl,
      baseUrlFromEnv,
      tokenConfigured
    }
  }
  const user = await requestJsonAtBase<{
    login?: string | null
    username?: string | null
    full_name?: string | null
  }>(config.apiBaseUrl, '/user', { timeoutMs: 4000, authConfig: config })
  return {
    configured: true,
    authenticated: user !== null,
    account: user?.login ?? user?.username ?? user?.full_name ?? null,
    baseUrl: config.apiBaseUrl,
    baseUrlFromEnv,
    tokenConfigured
  }
}

// Servers connected in Settings authenticate when their token was verified at connect time.
async function savedServerAuthStatus(): Promise<GiteaAuthStatus> {
  const server = (await getServerTokens().catch(() => []))[0]?.server
  return {
    configured: Boolean(server),
    authenticated: Boolean(server),
    account: server?.account ?? null,
    baseUrl: server?.baseUrl ?? null,
    tokenConfigured: Boolean(server)
  }
}

export async function getGiteaPullRequest(
  repoPath: string,
  prNumber: number,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<GiteaPullRequestInfo | null> {
  const repo = await getGiteaRepoRef(
    repoPath,
    connectionId,
    getHostedReviewLocalGitOptions(options)
  )
  if (!repo) {
    return null
  }
  const auth = await resolveGiteaAuth(repo)
  const raw = await requestJsonAtBase<RawGiteaPullRequest>(
    await giteaApiBaseUrlForRepo(repo),
    `/repos/${encodedRepoPath(repo)}/pulls/${encodeURIComponent(String(prNumber))}`
  )
  return raw ? normalizePullRequest(repo, auth, raw) : null
}

export async function getGiteaPullRequestForBranch(
  repoPath: string,
  branch: string,
  linkedPRNumber?: number | null,
  connectionId?: string | null,
  options: BranchLookupOptions = {},
  throwOnFailure = false
): Promise<GiteaPullRequestInfo | null> {
  const branchName = branch.replace(/^refs\/heads\//, '')
  const creationBase = options.creationBaseBranch
  if (!branchName && linkedPRNumber == null) {
    return null
  }

  const repo = await getGiteaRepoRef(
    repoPath,
    connectionId,
    getHostedReviewLocalGitOptions(options)
  )
  if (!repo) {
    if (creationBase) {
      throw new Error('Gitea repository could not be resolved')
    }
    return null
  }

  // Snapshot the base once so a Settings change cannot mix lookups across servers.
  const apiBase = await giteaApiBaseUrlForRepo(repo)
  const pullsPath = `/repos/${encodedRepoPath(repo)}/pulls`
  const findVisible = (pulls: readonly RawGiteaPullRequest[]) =>
    findVisibleBranchPullRequest(pulls, {
      apiBase,
      pullsPath,
      repoPath,
      branchName,
      linkedPRNumber,
      connectionId,
      options
    })
  const byHead =
    creationBase && branchName
      ? await findPullRequestByHead(auth, pullsPath, branchName)
      : undefined
  // A stranger's fork PR can hide this branch's own one behind the one-item limit.
  const direct = byHead ? await findVisible([byHead]) : byHead
  const scanKey = giteaPullRequestScanKey(repo, apiBase)
  const scan =
    branchName && direct === undefined
      ? await scanGiteaPullRequests(
          // Strict scans must not inherit an empty result produced by a failed lenient scan.
          throwOnFailure ? `${scanKey}::strict` : scanKey,
          (page) =>
            requestJsonPageAtBase<RawGiteaPullRequest>(
              apiBase,
              pullsPath,
              {
                searchParams: {
                  state: 'all',
                  sort: 'recentupdate',
                  page,
                  limit: PULL_REQUEST_PAGE_LIMIT
                },
                timeoutMs: PULL_REQUEST_LIST_TIMEOUT_MS,
                token: auth.token
              },
              throwOnFailure
            ),
          PULL_REQUEST_PAGE_LIMIT,
          MAX_PULL_REQUEST_PAGES
        )
      : null
  const raw = direct === undefined ? await findVisible(scan?.pullRequests ?? []) : direct
  if (raw) {
    const review = await normalizePullRequest(repo, raw)
    if (!review && creationBase) {
      throw new Error('Gitea returned an invalid pull request')
    }
    return review
  }

  if (typeof linkedPRNumber === 'number') {
    const linked = await requestJsonAtBase<RawGiteaPullRequest>(
      auth.apiBaseUrl,
      `${pullsPath}/${encodeURIComponent(String(linkedPRNumber))}`,
      { allowNotFound: true, token: auth.token },
      throwOnFailure
    )
    if (linked) {
      return normalizePullRequest(repo, auth, linked)
    }
  }
  if (scan?.status === 'capped' && creationBase && !raw) {
    // Qualify the source to use the exact route even for branches named `files` or `reviews`.
    const head = encodeURIComponent(`${repo.owner}:${branchName}`)
    const exact = await requestJsonAtBase<RawGiteaPullRequest>(
      auth.apiBaseUrl,
      `${pullsPath}/${encodeURIComponent(creationBase)}/${head}`,
      { allowNotFound: 'api', token: auth.token },
      true
    )
    if (exact === null) {
      // The server can mask a permissions failure as a 404. Recheck access to the same pulls API.
      await readPullRequests(auth, pullsPath, { limit: 1 })
      return null
    }
    const review = await normalizePullRequest(repo, auth, exact)
    if (!review || !matchesBranch(exact, branchName)) {
      throw new Error('Gitea returned an invalid pull request')
    }
    return (await findVisible([exact])) ? review : null
  }
  if (throwOnFailure && raw === undefined && scan && scan.status !== 'complete') {
    throw new Error('Gitea pull request scan is incomplete')
  }
  return null
}

/** Surface lookup failures as unavailable rather than a false missing review. */
export function getGiteaPullRequestForBranchOrThrow(
  repoPath: string,
  branch: string,
  linkedPRNumber?: number | null,
  connectionId?: string | null,
  options: BranchLookupOptions = {}
): Promise<GiteaPullRequestInfo | null> {
  return getGiteaPullRequestForBranch(repoPath, branch, linkedPRNumber, connectionId, options, true)
}

export async function getGiteaRepoSlug(
  repoPath: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<GiteaRepoRef | null> {
  return getGiteaRepoRef(repoPath, connectionId, getHostedReviewLocalGitOptions(options))
}
