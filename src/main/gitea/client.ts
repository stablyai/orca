import {
  deriveGiteaCommitStatus,
  mapGiteaPullRequest,
  type GiteaPullRequestInfo,
  type RawGiteaCombinedStatus,
  type RawGiteaPullRequest
} from './pull-request-mappers'
import { findPullRequestByHeadFilter } from './pull-request-head-filter'
import { matchesBranch } from './pull-request-head-ownership'
import {
  findVisibleBranchPullRequest,
  type BranchLookupOptions
} from './branch-pull-request-visibility'
import { getGiteaRepoRef, type GiteaRepoRef } from './repository-ref'
import { invalidateGiteaPullRequestScan, scanGiteaPullRequests } from './pull-request-scan-cache'
import { getRepoDefaultBranchName } from '../source-control/repo-default-branch'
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
  invalidateGiteaPullRequestScan(giteaPullRequestScanKey(repo, await giteaApiBaseUrlForRepo(repo)))
}

async function getCommitStatus(
  repo: GiteaRepoRef,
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
  raw: RawGiteaPullRequest
): Promise<GiteaPullRequestInfo | null> {
  const status = await getCommitStatus(repo, raw.head?.sha?.trim())
  return mapGiteaPullRequest(raw, status)
}

async function readPullRequests(
  baseUrl: string,
  pullsPath: string,
  searchParams: NonNullable<GiteaRequestOptions['searchParams']>
): Promise<RawGiteaPullRequest[]> {
  const list = await requestJsonAtBase<RawGiteaPullRequest[]>(
    baseUrl,
    pullsPath,
    { searchParams, timeoutMs: PULL_REQUEST_LIST_TIMEOUT_MS },
    true
  )
  if (!Array.isArray(list)) {
    throw new Error('Gitea returned an invalid pull request list')
  }
  return list
}

async function findPullRequestByHead(
  baseUrl: string,
  pullsPath: string,
  branch: string
): Promise<RawGiteaPullRequest | null | undefined> {
  const list = await readPullRequests(baseUrl, pullsPath, {
    head: branch,
    state: 'all',
    sort: 'recentupdate',
    limit: 1
  })
  // Servers without the filter ignore `head`. An empty list is authoritative either way.
  const first = list[0]
  // A recent comment on an old merged or closed PR can push the open PR past the one-item limit.
  if (first && (first.merged || first.state?.trim().toLowerCase() === 'closed')) {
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
    return {
      configured: false,
      authenticated: false,
      account: null,
      baseUrl: null,
      baseUrlFromEnv,
      tokenConfigured
    }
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
  const raw = await requestJsonAtBase<RawGiteaPullRequest>(
    await giteaApiBaseUrlForRepo(repo),
    `/repos/${encodedRepoPath(repo)}/pulls/${encodeURIComponent(String(prNumber))}`
  )
  return raw ? normalizePullRequest(repo, raw) : null
}

function scanRepoPullRequests(
  apiBase: string,
  pullsPath: string,
  scanKey: string,
  state: 'all' | 'open',
  throwOnFailure: boolean
) {
  const suffix =
    state === 'open'
      ? throwOnFailure
        ? '::open::strict'
        : '::open'
      : throwOnFailure
        ? '::strict'
        : ''
  // Strict scans must not inherit an empty result produced by a failed lenient scan.
  return scanGiteaPullRequests(
    `${scanKey}${suffix}`,
    (page) =>
      requestJsonPageAtBase<RawGiteaPullRequest>(
        apiBase,
        pullsPath,
        {
          searchParams: {
            state,
            sort: 'recentupdate',
            page,
            limit: PULL_REQUEST_PAGE_LIMIT
          },
          timeoutMs: PULL_REQUEST_LIST_TIMEOUT_MS
        },
        throwOnFailure
      ),
    PULL_REQUEST_PAGE_LIMIT,
    MAX_PULL_REQUEST_PAGES
  )
}

async function resolveNormalizedPullRequest(
  repo: GiteaRepoRef,
  raw: RawGiteaPullRequest,
  creationBase: string | undefined
): Promise<GiteaPullRequestInfo | null> {
  const review = await normalizePullRequest(repo, raw)
  if (!review && creationBase) {
    throw new Error('Gitea returned an invalid pull request')
  }
  return review
}

async function findPullRequestByExactRoute(args: {
  repo: GiteaRepoRef
  apiBase: string
  pullsPath: string
  branchName: string
  exactBase: string
  creationBase: string | undefined
  throwOnFailure: boolean
  findVisible: (
    pulls: readonly RawGiteaPullRequest[]
  ) => Promise<RawGiteaPullRequest | null | undefined>
}): Promise<GiteaPullRequestInfo | null> {
  const { repo, apiBase, pullsPath, branchName, exactBase, creationBase, findVisible } = args
  // Qualify the source to use the exact route even for branches named `files` or `reviews`.
  const head = encodeURIComponent(`${repo.owner}:${branchName}`)
  const exact = await requestJsonAtBase<RawGiteaPullRequest>(
    apiBase,
    `${pullsPath}/${encodeURIComponent(exactBase)}/${head}`,
    { allowNotFound: 'api' },
    creationBase ? true : args.throwOnFailure
  )
  if (exact === null) {
    if (creationBase) {
      // The server can mask a permissions failure as a 404. Recheck access to the same pulls API.
      await readPullRequests(apiBase, pullsPath, { limit: 1 })
    }
    return null
  }
  const review = await normalizePullRequest(repo, exact)
  if (!review || !matchesBranch(exact, branchName)) {
    if (creationBase || args.throwOnFailure) {
      throw new Error('Gitea returned an invalid pull request')
    }
    return null
  }
  return (await findVisible([exact])) ? review : null
}

async function findCappedScanPullRequest(args: {
  repo: GiteaRepoRef
  apiBase: string
  pullsPath: string
  scanKey: string
  repoPath: string
  branchName: string
  connectionId: string | null | undefined
  options: BranchLookupOptions
  creationBase: string | undefined
  throwOnFailure: boolean
  findVisible: (
    pulls: readonly RawGiteaPullRequest[]
  ) => Promise<RawGiteaPullRequest | null | undefined>
}): Promise<GiteaPullRequestInfo | null> {
  const {
    repo,
    apiBase,
    pullsPath,
    scanKey,
    repoPath,
    branchName,
    connectionId,
    options,
    creationBase,
    throwOnFailure,
    findVisible
  } = args
  // Recent closed PRs can push an older open PR past the capped `state=all` window; Gitea 1.25 ignores `head`.
  const openScan = await scanRepoPullRequests(apiBase, pullsPath, scanKey, 'open', throwOnFailure)
  if (throwOnFailure && openScan.status === 'failed') {
    throw new Error('Gitea pull request scan is incomplete')
  }
  const openRaw = await findVisible(openScan.pullRequests)
  if (openRaw !== undefined) {
    return openRaw ? resolveNormalizedPullRequest(repo, openRaw, creationBase) : null
  }
  const exactBase =
    creationBase ??
    (await getRepoDefaultBranchName(
      repoPath,
      connectionId,
      getHostedReviewLocalGitOptions(options)
    ))
  if (exactBase) {
    return findPullRequestByExactRoute({
      repo,
      apiBase,
      pullsPath,
      branchName,
      exactBase,
      creationBase,
      throwOnFailure,
      findVisible
    })
  }
  if (throwOnFailure && creationBase) {
    throw new Error('Gitea pull request scan is incomplete')
  }
  return null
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
  const scanKey = giteaPullRequestScanKey(repo, apiBase)
  const findByHeadFilter = () =>
    findPullRequestByHeadFilter(
      { apiBase, pullsPath, scanKey, branchName },
      linkedPRNumber,
      findVisible
    )
  let direct: RawGiteaPullRequest | null | undefined
  if (branchName && creationBase) {
    const byHead = await findPullRequestByHead(apiBase, pullsPath, branchName)
    // A stranger's fork PR can hide this branch's own one behind the one-item limit.
    direct = byHead ? await findVisible([byHead]) : byHead
  } else if (branchName && (options.active || options.userRefresh)) {
    // Background cards share the one bounded scan instead of sending a request per branch.
    direct = await findByHeadFilter()
  }
  const scan =
    branchName && direct === undefined
      ? await scanRepoPullRequests(apiBase, pullsPath, scanKey, 'all', throwOnFailure)
      : null
  const raw = direct === undefined ? await findVisible(scan?.pullRequests ?? []) : direct
  if (raw) {
    return resolveNormalizedPullRequest(repo, raw, creationBase)
  }

  if (typeof linkedPRNumber === 'number') {
    const linked = await requestJsonAtBase<RawGiteaPullRequest>(
      apiBase,
      `${pullsPath}/${encodeURIComponent(String(linkedPRNumber))}`,
      { allowNotFound: true },
      throwOnFailure
    )
    if (linked) {
      return normalizePullRequest(repo, linked)
    }
  }
  if (scan?.status === 'capped' && (raw === undefined || (creationBase && !raw))) {
    if (raw === undefined) {
      const beyondScan = await findByHeadFilter()
      if (beyondScan !== undefined) {
        return beyondScan ? resolveNormalizedPullRequest(repo, beyondScan, creationBase) : null
      }
    }
    if (branchName) {
      return findCappedScanPullRequest({
        repo,
        apiBase,
        pullsPath,
        scanKey,
        repoPath,
        branchName,
        connectionId,
        options,
        creationBase,
        throwOnFailure,
        findVisible
      })
    }
  }
  if (throwOnFailure && raw === undefined && scan && scan.status === 'failed') {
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
