import { mapGiteaPullRequestState, type RawGiteaPullRequest } from './pull-request-mappers'
import type { GiteaRepoRef } from './repository-ref'
import { shouldHideNonOpenReviewOnDefaultBranch } from '../source-control/repo-default-branch'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../source-control/hosted-review-git-options'
import {
  createStaleMergedReviewMemos,
  isStaleMergedReview
} from '../source-control/stale-merged-review'

export type GiteaBranchLookup = HostedReviewExecutionOptions & {
  // The inspected checkout HEAD scopes implicit merged-PR visibility.
  currentHeadOid?: string | null
  userRefresh?: boolean
}

type GiteaCommitsRequest = (
  path: string,
  searchParams: Record<string, string | number>
) => Promise<{ sha?: string | null }[] | null>

const COMMITS_PAGE_LIMIT = 50
const COMMITS_MAX_PAGES = 10
const staleMergedReviewMemos = createStaleMergedReviewMemos()

async function readPullRequestCommitIds(
  request: GiteaCommitsRequest,
  commitsPath: string
): Promise<ReadonlySet<string>> {
  const ids = new Set<string>()
  for (let page = 1; page <= COMMITS_MAX_PAGES; page += 1) {
    // verification and files are the costly parts of each commit; membership needs only the sha.
    const commits = await request(commitsPath, {
      page,
      limit: COMMITS_PAGE_LIMIT,
      verification: 'false',
      files: 'false'
    })
    if (!Array.isArray(commits)) {
      throw new Error('Invalid Gitea pull request commits')
    }
    for (const commit of commits) {
      const id = commit?.sha?.trim().toLowerCase()
      if (id) {
        ids.add(id)
      }
    }
    if (commits.length < COMMITS_PAGE_LIMIT) {
      break
    }
  }
  // Past the cap the set only proves membership; a HEAD outside it still needs the rebase proof.
  return ids
}

/** A merged PR from an earlier use of a reused branch name is history, not this branch's review. */
async function isStaleMergedGiteaPullRequest(args: {
  raw: RawGiteaPullRequest
  repo: GiteaRepoRef
  branchName: string
  linkedPRNumber: number | null | undefined
  repoPath: string
  connectionId?: string | null
  options: GiteaBranchLookup
  request: GiteaCommitsRequest
}): Promise<boolean> {
  const { raw, repo } = args
  if (mapGiteaPullRequestState(raw) !== 'merged' || typeof args.linkedPRNumber === 'number') {
    return false
  }
  const encodedRepo = `${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`
  const commitsPath = `/repos/${encodedRepo}/pulls/${encodeURIComponent(String(raw.number))}/commits`
  return isStaleMergedReview({
    memos: staleMergedReviewMemos,
    reviewHead: raw.head?.sha?.trim() || null,
    baseBranchName: raw.base?.ref?.trim() || undefined,
    commitsKey: JSON.stringify([repo.apiBaseUrl, commitsPath]),
    // A deleted head branch lists refs/pull/N/head, whose sha is frozen at the PR head.
    reviewHeadMayBeLive: raw.head?.ref?.trim() === args.branchName,
    readCommitIds: () => readPullRequestCommitIds(args.request, commitsPath),
    repoPath: args.repoPath,
    connectionId: args.connectionId,
    localGitOptions: getHostedReviewLocalGitOptions(args.options),
    currentHeadOid: args.options.currentHeadOid,
    userRefresh: args.options.userRefresh
  })
}

/** A non-open PR on the default branch, or a merged PR from an earlier use of the branch name, is not the branch's review. */
export async function isHiddenGiteaBranchPullRequest(args: {
  raw: RawGiteaPullRequest
  repo: GiteaRepoRef
  branchName: string
  linkedPRNumber: number | null | undefined
  repoPath: string
  connectionId?: string | null
  options: GiteaBranchLookup
  request: GiteaCommitsRequest
}): Promise<boolean> {
  return (
    (await shouldHideNonOpenReviewOnDefaultBranch({
      state: mapGiteaPullRequestState(args.raw),
      reviewNumber: args.raw.number ?? null,
      linkedReviewNumber: args.linkedPRNumber,
      branchName: args.branchName,
      repoPath: args.repoPath,
      connectionId: args.connectionId,
      localGitOptions: getHostedReviewLocalGitOptions(args.options)
    })) || (await isStaleMergedGiteaPullRequest(args))
  )
}
