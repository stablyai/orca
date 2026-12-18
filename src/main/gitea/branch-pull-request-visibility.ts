import { mapGiteaPullRequestState, type RawGiteaPullRequest } from './pull-request-mappers'
import { requestJsonAtBase } from './api-request'
import { isOpenOrDraft, ownedBranchPullRequests } from './pull-request-head-ownership'
import { shouldHideNonOpenReviewOnDefaultBranch } from '../source-control/repo-default-branch'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../source-control/hosted-review-git-options'
import {
  createStaleMergedReviewMemos,
  isStaleMergedReview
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

async function readPullRequestCommitIds(
  apiBase: string,
  commitsPath: string
): Promise<ReadonlySet<string>> {
  const ids = new Set<string>()
  for (let page = 1; page <= COMMITS_MAX_PAGES; page += 1) {
    // verification and files are the costly parts of each commit; membership needs only the sha.
    const commits = await requestJsonAtBase<{ sha?: string | null }[]>(
      apiBase,
      commitsPath,
      { searchParams: { page, limit: COMMITS_PAGE_LIMIT, verification: 'false', files: 'false' } },
      true
    )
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
      return ids
    }
  }
  throw new Error('Incomplete Gitea pull request commit list')
}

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
): Promise<RawGiteaPullRequest | undefined> {
  const { apiBase, pullsPath, repoPath, branchName, linkedPRNumber, connectionId, options } = args
  const localGitOptions = getHostedReviewLocalGitOptions(options)
  const owned = await ownedBranchPullRequests(pulls, {
    repoPath,
    branchName,
    linkedPRNumber,
    connectionId,
    localGitOptions
  })
  const active = owned.find(isOpenOrDraft)
  if (active) {
    return active
  }
  for (const raw of owned) {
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
      continue
    }
    if (state !== 'merged' || linkedPRNumber != null) {
      return raw
    }
    const commitsPath = `${pullsPath}/${encodeURIComponent(String(raw.number))}/commits`
    const stale = await isStaleMergedReview({
      memos: staleMergedReviewMemos,
      reviewHead: raw.head?.sha?.trim() || null,
      baseBranchName: raw.base?.ref?.trim() || undefined,
      commitsKey: JSON.stringify([apiBase, commitsPath]),
      // A deleted head branch lists refs/pull/N/head, whose sha is frozen at the PR head.
      reviewHeadMayBeLive: raw.head?.ref?.trim() === branchName,
      readCommitIds: () => readPullRequestCommitIds(apiBase, commitsPath),
      repoPath,
      connectionId,
      localGitOptions,
      currentHeadOid: options.currentHeadOid,
      userRefresh: options.userRefresh
    })
    if (!stale) {
      return raw
    }
  }
  return undefined
}
