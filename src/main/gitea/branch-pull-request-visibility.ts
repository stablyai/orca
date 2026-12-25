import { mapGiteaPullRequestState, type RawGiteaPullRequest } from './pull-request-mappers'
import { requestJsonAtBase } from './api-request'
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
}

const COMMITS_PAGE_LIMIT = 50
const COMMITS_MAX_PAGES = 10
const staleMergedReviewMemos = createStaleMergedReviewMemos()

type RawCommit = { sha?: string | null; parents?: { sha?: string | null }[] | null }

async function readPullRequestCommits(
  apiBase: string,
  commitsPath: string
): Promise<MergedReviewCommits> {
  const ids = new Set<string>()
  const parents = new Set<string>()
  for (let page = 1; page <= COMMITS_MAX_PAGES; page += 1) {
    let hasMore = false
    // The commit graph needs neither signature verification nor file details.
    const commits = await requestJsonAtBase<RawCommit[]>(
      apiBase,
      commitsPath,
      {
        searchParams: { page, limit: COMMITS_PAGE_LIMIT, verification: 'false', files: 'false' },
        onResponse: (response) => {
          // A server can cap page size below the requested limit.
          hasMore = response.headers.get('x-hasmore') === 'true'
        }
      },
      true
    )
    if (!Array.isArray(commits)) {
      throw new Error('Invalid Gitea pull request commits')
    }
    for (const commit of commits) {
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
    if (!hasMore && commits.length < COMMITS_PAGE_LIMIT) {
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

/** Null means the branch's own PR was found but is history; undefined means none was found. */
export async function findVisibleBranchPullRequest(
  pulls: readonly RawGiteaPullRequest[],
  args: {
    apiBase: string
    pullsPath: string
    repoPath: string
    branchName: string
    linkedPRNumber?: number | null
    connectionId?: string | null
    options: BranchLookupOptions
  }
): Promise<RawGiteaPullRequest | null | undefined> {
  const { apiBase, pullsPath, repoPath, branchName, linkedPRNumber, connectionId, options } = args
  const localGitOptions = getHostedReviewLocalGitOptions(options)
  const { current: raw, newerClosed } = await findOwnedBranchPullRequests(pulls, {
    repoPath,
    branchName,
    linkedPRNumber,
    connectionId,
    localGitOptions
  })
  if (!raw) {
    return undefined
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
  if (state !== 'merged' || linkedPRNumber != null) {
    return raw
  }
  const commitsPath = `${pullsPath}/${encodeURIComponent(String(raw.number))}/commits`
  // Forgejo and older Gitea can list the live branch tip unless the branch was deleted.
  const headRef = raw.head?.ref?.trim()
  const frozenRef = headRef !== branchName && headRef === `refs/pull/${raw.number}/head`
  const stale = await isStaleMergedReview({
    memos: staleMergedReviewMemos,
    reviewHead: frozenRef ? raw.head?.sha?.trim() || null : null,
    baseBranchName: raw.base?.ref?.trim() || undefined,
    commitsKey: JSON.stringify([apiBase, commitsPath]),
    readCommits: () => readPullRequestCommits(apiBase, commitsPath),
    repoPath,
    connectionId,
    localGitOptions,
    currentHeadOid: options.currentHeadOid,
    userRefresh: options.userRefresh
  })
  return stale ? (newerClosed ?? null) : raw
}
