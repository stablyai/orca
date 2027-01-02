import { mapGiteaPullRequestState, type RawGiteaPullRequest } from './pull-request-mappers'
import { requestJsonPageAtBase } from './api-request'
import type { GiteaResolvedAuth } from './requests/gitea-request'
import { findOwnedBranchPullRequests } from './pull-request-head-ownership'
import { shouldHideNonOpenReviewOnDefaultBranch } from '../source-control/repo-default-branch'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../source-control/hosted-review-git-options'
import {
  createStaleMergedReviewMemos,
  isStaleMergedReview,
  type MergedReviewCommits
} from '../source-control/stale-merged-review'

export type BranchLookupOptions = HostedReviewExecutionOptions & {
  creationBaseBranch?: string
  // The inspected checkout HEAD scopes implicit merged-PR visibility.
  currentHeadOid?: string | null
  userRefresh?: boolean
  active?: boolean
}

const COMMITS_PAGE_LIMIT = 50
const COMMITS_MAX_PAGES = 10
// A fetch can make an unproven rebase provable without changing its memo key.
const staleMergedReviewMemos = createStaleMergedReviewMemos(5 * 60_000)

type RawCommit = { sha?: string | null; parents?: { sha?: string | null }[] | null }

async function readPullRequestCommits(
  auth: GiteaResolvedAuth,
  commitsPath: string
): Promise<MergedReviewCommits> {
  const ids = new Set<string>()
  const parents = new Set<string>()
  for (let page = 1; page <= COMMITS_MAX_PAGES; page += 1) {
    // The commit graph needs neither signature verification nor file details.
    const response = await requestJsonPageAtBase<RawCommit>(
      auth.apiBaseUrl,
      commitsPath,
      {
        searchParams: { page, limit: COMMITS_PAGE_LIMIT, verification: 'false', files: 'false' },
        token: auth.token
      },
      true
    )
    if (!Array.isArray(response?.list)) {
      throw new Error('Invalid Gitea pull request commits')
    }
    for (const commit of response.list) {
      const id = commit?.sha?.trim().toLowerCase()
      if (!id) {
        throw new Error('Missing Gitea pull request commit SHA')
      }
      ids.add(id)
      for (const parent of commit.parents ?? []) {
        const parentId = parent.sha?.trim().toLowerCase()
        if (parentId) {
          parents.add(parentId)
        }
      }
    }
    // A server can cap pages below our limit, so a short page proves the end only without a Link header.
    if (!(response.hasMore ?? response.list.length >= COMMITS_PAGE_LIMIT)) {
      // A PR merged by hand can have its head as merge base, which leaves the range empty.
      if (ids.size === 0) {
        throw new Error('Empty Gitea pull request commit list')
      }
      // In the complete merge-base..PR-head range only the tip is nobody's parent.
      // Missing parent links can leave several candidates, so never guess from page order.
      const tips = [...ids].filter((id) => !parents.has(id))
      return { ids, head: tips.length === 1 ? tips[0] : null }
    }
  }
  throw new Error('Incomplete Gitea pull request commit list')
}

/** Null means a PR was found but is history or a rejected unverified fork's; undefined means none was found. */
export async function findVisibleBranchPullRequest(
  pulls: readonly RawGiteaPullRequest[],
  args: {
    auth: GiteaResolvedAuth
    pullsPath: string
    repoPath: string
    branchName: string
    linkedPRNumber?: number | null
    connectionId?: string | null
    options: BranchLookupOptions
    /** Rejects a fork's PR while the push repository is unreadable, and reports it. */
    onUnverifiedFork?: () => void
  }
): Promise<RawGiteaPullRequest | null | undefined> {
  const { auth, pullsPath, repoPath, branchName, linkedPRNumber, connectionId, options } = args
  const localGitOptions = getHostedReviewLocalGitOptions(options)
  const owned = await findOwnedBranchPullRequests(pulls, {
    repoPath,
    branchName,
    linkedPRNumber,
    connectionId,
    localGitOptions
  })
  const { current: raw, newerClosed } = owned
  if (!raw) {
    return undefined
  }
  const acceptVisible = (): RawGiteaPullRequest | null => {
    if (args.onUnverifiedFork && owned.isUnverifiedFork) {
      args.onUnverifiedFork()
      return null
    }
    return raw
  }
  const state = mapGiteaPullRequestState(raw)
  if (
    !options.creationBaseBranch &&
    (await shouldHideNonOpenReviewOnDefaultBranch({
      state,
      reviewNumber: raw.number ?? null,
      linkedReviewNumber: linkedPRNumber,
      branchName,
      repoPath,
      connectionId,
      localGitOptions
    }))
  ) {
    return null
  }
  if (state !== 'merged' || linkedPRNumber === raw.number) {
    return acceptVisible()
  }
  const commitsPath = `${pullsPath}/${encodeURIComponent(String(raw.number))}/commits`
  // Forgejo and older Gitea can list the live branch tip unless the branch was deleted.
  const headRef = raw.head?.ref?.trim()
  const frozenRef = headRef !== branchName && headRef === `refs/pull/${raw.number}/head`
  const stale = await isStaleMergedReview({
    memos: staleMergedReviewMemos,
    reviewHead: frozenRef ? raw.head?.sha?.trim() || null : null,
    baseBranchName: raw.base?.ref?.trim() || undefined,
    commitsKey: JSON.stringify([auth.apiBaseUrl, commitsPath]),
    readCommits: () => readPullRequestCommits(auth, commitsPath),
    repoPath,
    connectionId,
    localGitOptions,
    currentHeadOid: options.currentHeadOid,
    userRefresh: options.userRefresh
  })
  return stale ? (newerClosed ?? null) : acceptVisible()
}
