import { findOwnedBranchPullRequestInList } from './pull-request-head-ownership'
import {
  mapAtomGitPullRequest,
  mapAtomGitPullRequestState,
  type AtomGitPullRequestInfo,
  type RawAtomGitPullRequest
} from './pull-request-mappers'
import { shouldHideNonOpenReviewOnDefaultBranch } from '../source-control/repo-default-branch'
import { getAtomGitRepoRef, type AtomGitRepoRef } from './repository-ref'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../source-control/hosted-review-git-options'
import { requestJsonAtBase } from './api-request'
import { atomGitApiBaseUrl } from './auth-config'

const PULL_REQUEST_LIST_TIMEOUT_MS = 15_000
const PULL_REQUEST_PAGE_LIMIT = 50
const MAX_PULL_REQUEST_PAGES = 5

export type AtomGitAuthStatus = {
  configured: boolean
  authenticated: boolean
  account: string | null
  baseUrl: string | null
  tokenConfigured: boolean
}

function encodedRepoPath(repo: AtomGitRepoRef): string {
  return `${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`
}

export async function getAtomGitAuthStatus(): Promise<AtomGitAuthStatus> {
  // AtomGit serves public data anonymously; authenticated only when a token resolves a user.
  const user = await requestJsonAtBase<{ login?: string | null; username?: string | null }>(
    atomGitApiBaseUrl(),
    '/user',
    { timeoutMs: 4000 }
  )
  return {
    configured: true,
    authenticated: user !== null,
    account: user?.login ?? user?.username ?? null,
    baseUrl: atomGitApiBaseUrl(),
    tokenConfigured: true
  }
}

export async function getAtomGitPullRequest(
  repoPath: string,
  prNumber: number,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<AtomGitPullRequestInfo | null> {
  const repo = await getAtomGitRepoRef(
    repoPath,
    connectionId,
    getHostedReviewLocalGitOptions(options)
  )
  if (!repo) {
    return null
  }
  const raw = await requestJsonAtBase<RawAtomGitPullRequest>(
    atomGitApiBaseUrl(),
    `/repos/${encodedRepoPath(repo)}/pulls/${encodeURIComponent(String(prNumber))}`
  )
  return raw ? mapAtomGitPullRequest(raw, 'neutral') : null
}

async function readPullRequests(
  repo: AtomGitRepoRef,
  searchParams: Record<string, string | number>,
  throwOnFailure: boolean
): Promise<RawAtomGitPullRequest[]> {
  const list = await requestJsonAtBase<RawAtomGitPullRequest[]>(
    atomGitApiBaseUrl(),
    `/repos/${encodedRepoPath(repo)}/pulls`,
    { searchParams, timeoutMs: PULL_REQUEST_LIST_TIMEOUT_MS },
    throwOnFailure
  )
  if (!Array.isArray(list)) {
    if (throwOnFailure) {
      throw new Error('AtomGit returned an invalid pull request list')
    }
    return []
  }
  return list
}

async function findOwnedBranchPullRequest(
  repo: AtomGitRepoRef,
  branchName: string,
  linkedPRNumber: number | null | undefined,
  repoPath: string,
  connectionId: string | null | undefined,
  options: HostedReviewExecutionOptions,
  creationBase: string | undefined,
  throwOnFailure: boolean
): Promise<AtomGitPullRequestInfo | null> {
  // AtomGit v5 filters PRs by base, not head, so scan recent pages and match the head branch here.
  // Candidates accumulate across pages: ownership precedence (linked PR first, open over closed)
  // must run over the whole scan, not per page — a linked PR on a later page outranks an
  // earlier page's closed PR.
  const candidates: RawAtomGitPullRequest[] = []
  let scanComplete = false
  for (let page = 1; page <= MAX_PULL_REQUEST_PAGES; page++) {
    const pulls = await readPullRequests(
      repo,
      { state: 'all', page, per_page: PULL_REQUEST_PAGE_LIMIT },
      throwOnFailure
    )
    candidates.push(...pulls)
    if (pulls.length < PULL_REQUEST_PAGE_LIMIT) {
      scanComplete = true
      break
    }
  }
  if (candidates.length === 0 && !scanComplete && throwOnFailure) {
    // Distinguish "no PR" from "could not read the list" so caches keep last-known state.
    await readPullRequests(repo, { state: 'all', page: 1, per_page: 1 }, true)
  }
  const owned = await findOwnedBranchPullRequestInList(candidates, {
    repoPath,
    branchName,
    linkedPRNumber,
    connectionId,
    localGitOptions: getHostedReviewLocalGitOptions(options)
  })
  // A capped scan cannot prove absence: surface unavailable so caches keep last-known state
  // and creation eligibility does not authorize a duplicate PR. This must run before the
  // default-branch hiding path returns null — a hidden result is still not an authoritative
  // absence when newer PRs may exist beyond the scan window.
  if (!scanComplete && throwOnFailure && candidates.length > 0 && !owned) {
    throw new Error('AtomGit pull request scan is incomplete')
  }
  if (owned) {
    const hideOnDefaultBranch =
      !creationBase &&
      (await shouldHideNonOpenReviewOnDefaultBranch({
        state: mapAtomGitPullRequestState(owned),
        reviewNumber: owned.number ?? null,
        linkedReviewNumber: linkedPRNumber,
        branchName,
        repoPath,
        connectionId,
        localGitOptions: getHostedReviewLocalGitOptions(options)
      }))
    return hideOnDefaultBranch ? null : mapAtomGitPullRequest(owned, 'neutral')
  }
  return null
}

export async function getAtomGitPullRequestForBranch(
  repoPath: string,
  branch: string,
  linkedPRNumber?: number | null,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions & { creationBaseBranch?: string } = {},
  throwOnFailure = false
): Promise<AtomGitPullRequestInfo | null> {
  const branchName = branch.replace(/^refs\/heads\//, '')
  const creationBase = options.creationBaseBranch
  if (!branchName && linkedPRNumber == null) {
    return null
  }

  const repo = await getAtomGitRepoRef(
    repoPath,
    connectionId,
    getHostedReviewLocalGitOptions(options)
  )
  if (!repo) {
    if (creationBase) {
      throw new Error('AtomGit repository could not be resolved')
    }
    return null
  }

  // An explicit linked/reference id is authoritative: fetch it directly first so a
  // reference on another branch (or beyond the scan window) still resolves. Only a
  // branch-scoped lookup (no linked id) relies on the scan.
  if (typeof linkedPRNumber === 'number') {
    const linked = await requestJsonAtBase<RawAtomGitPullRequest>(
      atomGitApiBaseUrl(),
      `/repos/${encodedRepoPath(repo)}/pulls/${encodeURIComponent(String(linkedPRNumber))}`,
      { allowNotFound: true },
      throwOnFailure
    )
    if (linked) {
      return mapAtomGitPullRequest(linked, 'neutral')
    }
  }

  return findOwnedBranchPullRequest(
    repo,
    branchName,
    linkedPRNumber ?? null,
    repoPath,
    connectionId,
    options,
    creationBase,
    throwOnFailure
  )
}

/** Surface lookup failures as unavailable rather than a false missing review. */
export function getAtomGitPullRequestForBranchOrThrow(
  repoPath: string,
  branch: string,
  linkedPRNumber?: number | null,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions & { creationBaseBranch?: string } = {}
): Promise<AtomGitPullRequestInfo | null> {
  return getAtomGitPullRequestForBranch(
    repoPath,
    branch,
    linkedPRNumber,
    connectionId,
    options,
    true
  )
}

export async function getAtomGitRepoSlug(
  repoPath: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<AtomGitRepoRef | null> {
  return getAtomGitRepoRef(repoPath, connectionId, getHostedReviewLocalGitOptions(options))
}
