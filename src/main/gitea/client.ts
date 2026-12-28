import {
  deriveGiteaCommitStatus,
  mapGiteaPullRequest,
  mapGiteaPullRequestState,
  type GiteaPullRequestInfo,
  type RawGiteaCombinedStatus,
  type RawGiteaPullRequest
} from './pull-request-mappers'
import { findPullRequestByHeadFilter, supportsHeadFilter } from './pull-request-head-filter'
import { matchesBranch, readGiteaPushRepoNames } from './pull-request-head-ownership'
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
  const findVisible = (pulls: readonly RawGiteaPullRequest[], onUnverifiedFork?: () => void) =>
    findVisibleBranchPullRequest(pulls, {
      apiBase,
      pullsPath,
      repoPath,
      branchName,
      linkedPRNumber,
      connectionId,
      options,
      onUnverifiedFork
    })
  const scanKey = giteaPullRequestScanKey(repo, apiBase)
  let hasUnverifiedFork = false
  const noteUnverifiedFork = () => {
    hasUnverifiedFork = true
  }
  const findByHeadFilter = async () => {
    const found = await findPullRequestByHeadFilter(
      { apiBase, pullsPath, scanKey, branchName },
      linkedPRNumber,
      (pulls) => findVisible(pulls, noteUnverifiedFork)
    )
    // The shared scan still accepts a recent fork PR.
    return hasUnverifiedFork ? undefined : found
  }
  const isInspected = options.active || options.userRefresh
  let direct: RawGiteaPullRequest | null | undefined
  if (branchName && creationBase) {
    const byHead = await findPullRequestByHead(apiBase, pullsPath, branchName)
    // A stranger's fork PR can hide this branch's own one behind the one-item limit,
    // so the shared scan decides while the fork is unverified.
    let isUnverified = false
    const visible = byHead
      ? await findVisible([byHead], () => {
          isUnverified = true
        })
      : byHead
    direct = isUnverified ? undefined : visible
    if (byHead === null) {
      // Gitea's head filter omits fork PRs, unlike Forgejo's, so a branch pushed to a fork needs the scan.
      const pushesTo = await readGiteaPushRepoNames({
        repoPath,
        branchName,
        connectionId,
        localGitOptions: getHostedReviewLocalGitOptions(options)
      })
      const base = `${repo.owner}/${repo.repo}`.toLowerCase()
      const pushesToFork = pushesTo?.some((name) => name !== base)
      direct = pushesToFork && !(await supportsHeadFilter(apiBase)) ? undefined : null
    }
  } else if (branchName && isInspected) {
    // Background cards share the one bounded scan instead of sending a request per branch.
    direct = await findByHeadFilter()
  }
  const scanPulls = (state: 'all' | 'open') =>
    scanGiteaPullRequests(
      // Strict scans must not inherit an empty result produced by a failed lenient scan.
      `${scanKey}::${state}${throwOnFailure ? '::strict' : ''}`,
      (page) =>
        requestJsonPageAtBase<RawGiteaPullRequest>(
          apiBase,
          pullsPath,
          {
            searchParams: { state, sort: 'recentupdate', page, limit: PULL_REQUEST_PAGE_LIMIT },
            timeoutMs: PULL_REQUEST_LIST_TIMEOUT_MS
          },
          throwOnFailure
        ),
      PULL_REQUEST_PAGE_LIMIT,
      MAX_PULL_REQUEST_PAGES
    )
  const scan = branchName && direct === undefined ? await scanPulls('all') : null
  const raw = direct === undefined ? await findVisible(scan?.pullRequests ?? []) : direct
  const normalizeFound = async (found: RawGiteaPullRequest) => {
    const review = await normalizePullRequest(repo, found)
    if (!review && creationBase) {
      throw new Error('Gitea returned an invalid pull request')
    }
    return review
  }
  const isOpenOrDraft = (pull: RawGiteaPullRequest) =>
    ['open', 'draft'].includes(mapGiteaPullRequestState(pull))
  const deferHistory =
    scan?.status === 'capped' &&
    linkedPRNumber == null &&
    raw !== undefined &&
    (raw === null || !isOpenOrDraft(raw))
  if (raw && !deferHistory) {
    return normalizeFound(raw)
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
  const reportUndecided = (): null => {
    if (throwOnFailure) {
      throw new Error('Gitea pull request scan is incomplete')
    }
    return null
  }
  if (scan?.status === 'capped' && (creationBase || raw === undefined || deferHistory)) {
    const beyondScan = creationBase || deferHistory ? undefined : await findByHeadFilter()
    if (hasUnverifiedFork && !deferHistory) {
      return reportUndecided()
    }
    if (beyondScan !== undefined) {
      return beyondScan && normalizePullRequest(repo, beyondScan)
    }
    // Recently updated closed PRs can push an older open PR out of the capped scan.
    const openScan = await scanPulls('open')
    const open = await findVisible(openScan.pullRequests, noteUnverifiedFork)
    if (open && isOpenOrDraft(open)) {
      return normalizeFound(open)
    }
    const noOpenMatch = openScan.status === 'complete' && open === undefined && !hasUnverifiedFork
    if (deferHistory) {
      if (noOpenMatch) {
        return raw ? normalizeFound(raw) : null
      }
      if (!creationBase || openScan.status !== 'capped') {
        return reportUndecided()
      }
    }
    // The exact route can name an old closed PR, so it cannot prove absence on its own.
    const canProveAbsence = isInspected && noOpenMatch
    const exactBase =
      creationBase ||
      (canProveAbsence
        ? scan.pullRequests[0]?.base?.repo?.default_branch?.trim() ||
          (await getRepoDefaultBranchName(
            repoPath,
            connectionId,
            getHostedReviewLocalGitOptions(options)
          ))
        : null)
    // Qualify the source to use the exact route even for branches named `files` or `reviews`.
    const head = encodeURIComponent(`${repo.owner}:${branchName}`)
    const exact = exactBase
      ? await requestJsonAtBase<RawGiteaPullRequest>(
          apiBase,
          `${pullsPath}/${encodeURIComponent(exactBase)}/${head}`,
          { allowNotFound: 'api' },
          true
        )
      : null
    if (openScan.status === 'capped') {
      // Only a verified live match can settle creation while older open PRs remain unscanned.
      if (!exact || !isOpenOrDraft(exact) || !(await findVisible([exact], noteUnverifiedFork))) {
        return reportUndecided()
      }
      return normalizeFound(exact)
    }
    if (exact) {
      const review = await normalizePullRequest(repo, exact)
      if (!review || !matchesBranch(exact, branchName)) {
        throw new Error('Gitea returned an invalid pull request')
      }
      if (await findVisible([exact])) {
        return review
      }
    } else if (creationBase) {
      // The server can mask a permissions failure as a 404. Recheck access to the same pulls API.
      await readPullRequests(apiBase, pullsPath, { limit: 1 })
    }
    // Without a base the exact route was never asked, so absence is unproven.
    if (exactBase) {
      return null
    }
  }
  const isScanIncomplete = raw === undefined && scan && scan.status !== 'complete'
  return hasUnverifiedFork || isScanIncomplete ? reportUndecided() : null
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
