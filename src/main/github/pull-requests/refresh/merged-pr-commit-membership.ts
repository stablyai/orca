import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { codeHostReadExecutionScope as githubReadExecutionScope } from '../../../source-control/code-host-read-execution-scope'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../../api/rate-limit'
import { githubHostExecOptions } from '../../repositories/github-repository-host'
import { githubRepoIdentityKey } from '../../../../shared/github/repositories/repository-identity-key'
import type { GitHubRepoExecOptions } from '../../repositories/github-api-repository'
import {
  COMMIT_ID_SET_RETENTION,
  type MergedReviewCommitMembership as MergedPRCommitMembership,
  MergedReviewMembershipMemo
} from '../../../source-control/merged-review-membership-memo'
import type { GitHubRepositoryIdentity as OwnerRepo } from '../../../../shared/github/repositories/repository-identity'

const COMMIT_PULLS_PAGE_SIZE = 100
const COMMIT_PULLS_MAX_PAGES = 5
export type MergedPRHeadRelationship = MergedPRCommitMembership | 'associated'
const membershipMemo = new MergedReviewMembershipMemo<MergedPRHeadRelationship>()

/** Force-push history proves association only; it cannot prove those changes landed. */
export async function getMergedPRHeadRelationship(args: {
  ownerRepo: OwnerRepo
  prNumber: number
  commitOid: string
  ghOptions: GitHubRepoExecOptions
}): Promise<MergedPRHeadRelationship> {
  const oid = args.commitOid.trim().toLowerCase()
  if (!/^[0-9a-f]{4,64}$/.test(oid) || !Number.isInteger(args.prNumber)) {
    return 'unknown'
  }
  const owner = args.ownerRepo.owner
  const repo = args.ownerRepo.repo
  const ghOptions = { ...args.ghOptions, ...githubHostExecOptions(args.ownerRepo) }
  const cacheKey = `${githubReadExecutionScope(ghOptions)}\0${githubRepoIdentityKey(args.ownerRepo)}#${args.prNumber}@${oid}`
  const cached = membershipMemo.peek(cacheKey)
  if (cached !== undefined) {
    return cached
  }
  // An unrun probe cannot justify clearing a durable linked PR.
  if (repositoryRateLimitGuard(args.ownerRepo, 'core', ghOptions).blocked) {
    return 'unknown'
  }
  return membershipMemo.read(cacheKey, async () => {
    try {
      // Paginate until found or a short page proves absence; a full final page leaves membership unknown.
      for (let page = 1; page <= COMMIT_PULLS_MAX_PAGES; page += 1) {
        if (page > 1 && repositoryRateLimitGuard(args.ownerRepo, 'core', ghOptions).blocked) {
          return 'unknown'
        }
        noteRepositoryRateLimitSpend(args.ownerRepo, 'core', 1, ghOptions)
        const { stdout } = await ghExecFileAsync(
          [
            'api',
            `repos/${owner}/${repo}/commits/${oid}/pulls?per_page=${COMMIT_PULLS_PAGE_SIZE}&page=${page}`
          ],
          ghOptions
        )
        const parsed = JSON.parse(stdout) as unknown
        // Non-array success is unverified, not evidence that a durable link should be cleared.
        if (!Array.isArray(parsed)) {
          return 'unknown'
        }
        const entries = parsed
        const contained = entries.some(
          (entry) =>
            typeof entry === 'object' &&
            entry !== null &&
            (entry as { number?: unknown }).number === args.prNumber
        )
        if (contained) {
          return 'contained'
        }
        if (entries.length < COMMIT_PULLS_PAGE_SIZE) {
          const history = await readForcePushHistory(args.ownerRepo, args.prNumber, ghOptions)
          if (history.earlierHeadOids.has(oid)) {
            return 'associated'
          }
          return history.isComplete ? 'not-contained' : 'unknown'
        }
      }
      return 'unknown'
    } catch {
      // A local commit can become queryable after push; preserve links until verification succeeds.
      return 'unknown'
    }
  })
}

const FORCE_PUSH_EVENTS_LIMIT = 100
type ForcePushHistory = { earlierHeadOids: ReadonlySet<string>; isComplete: boolean }
const forcePushHistoryMemo = new MergedReviewMembershipMemo<ForcePushHistory>()

const forcePushTimelineSchema = lazyZodSchema(() =>
  z.object({
    data: z.object({
      repository: z
        .object({
          pullRequest: z
            .object({
              timelineItems: z.object({
                pageInfo: z.object({ hasPreviousPage: z.boolean() }),
                nodes: z.array(
                  z.object({ beforeCommit: z.object({ oid: z.string() }).nullish() }).nullable()
                )
              })
            })
            .nullable()
        })
        .nullable()
    })
  })
)

// A rebase pushed from another checkout drops this commit's PR association; the PR's force-push
// history still names it, so the checkout provably held this PR's head.
async function readForcePushHistory(
  ownerRepo: OwnerRepo,
  prNumber: number,
  ghOptions: GitHubRepoExecOptions
): Promise<ForcePushHistory> {
  if (repositoryRateLimitGuard(ownerRepo, 'graphql', ghOptions).blocked) {
    throw new Error('GitHub API budget is exhausted')
  }
  noteRepositoryRateLimitSpend(ownerRepo, 'graphql', 1, ghOptions)
  const { stdout } = await ghExecFileAsync(
    [
      'api',
      'graphql',
      '-f',
      `query=query($owner: String!, $repo: String!, $number: Int!) { repository(owner: $owner, name: $repo) { pullRequest(number: $number) { timelineItems(itemTypes: [HEAD_REF_FORCE_PUSHED_EVENT], last: ${FORCE_PUSH_EVENTS_LIMIT}) { pageInfo { hasPreviousPage } nodes { ... on HeadRefForcePushedEvent { beforeCommit { oid } } } } } } }`,
      '-f',
      `owner=${ownerRepo.owner}`,
      '-f',
      `repo=${ownerRepo.repo}`,
      '-F',
      `number=${prNumber}`
    ],
    ghOptions
  )
  const { data } = forcePushTimelineSchema.parse(JSON.parse(stdout))
  const timeline = data.repository?.pullRequest?.timelineItems
  if (!timeline) {
    throw new Error('GitHub returned no pull request timeline')
  }
  const oids = timeline.nodes.map((node) => node?.beforeCommit?.oid.toLowerCase())
  return {
    earlierHeadOids: new Set(oids.filter((oid) => oid !== undefined)),
    isComplete: !timeline.pageInfo.hasPreviousPage && oids.every(Boolean)
  }
}

// GitHub lists at most 250 commits of one PR.
const PR_COMMITS_LIST_LIMIT = 250
const PR_COMMITS_PAGE_SIZE = 100
const PR_COMMITS_MAX_PAGES = 3
const prCommitIdsMemo = new MergedReviewMembershipMemo<ReadonlySet<string>>(COMMIT_ID_SET_RETENTION)
const prCommitsSchema = lazyZodSchema(() => z.array(z.object({ sha: z.string() })))

/** Reads the closed PR's own history: GitHub's commit-to-PR lookup may omit closed PRs. */
export async function closedPRExcludesHead(args: {
  ownerRepo: OwnerRepo
  prNumber: number
  prHeadOid: string
  headOid: string
  ghOptions: GitHubRepoExecOptions
  userRefresh?: boolean
}): Promise<boolean> {
  const { owner, repo } = args.ownerRepo
  const prHeadOid = args.prHeadOid.toLowerCase()
  const headOid = args.headOid.toLowerCase()
  const ghOptions = { ...args.ghOptions, ...githubHostExecOptions(args.ownerRepo) }
  const loadCommitIds = async (): Promise<ReadonlySet<string>> => {
    const ids = new Set<string>()
    for (let page = 1; page <= PR_COMMITS_MAX_PAGES; page += 1) {
      if (repositoryRateLimitGuard(args.ownerRepo, 'core', ghOptions).blocked) {
        throw new Error('GitHub API budget is exhausted')
      }
      noteRepositoryRateLimitSpend(args.ownerRepo, 'core', 1, ghOptions)
      const { stdout } = await ghExecFileAsync(
        [
          'api',
          `repos/${owner}/${repo}/pulls/${args.prNumber}/commits?per_page=${PR_COMMITS_PAGE_SIZE}&page=${page}`
        ],
        ghOptions
      )
      const commits = prCommitsSchema.parse(JSON.parse(stdout))
      for (const { sha } of commits) {
        ids.add(sha.toLowerCase())
      }
      if (commits.length < PR_COMMITS_PAGE_SIZE) {
        break
      }
    }
    return ids
  }
  const memoKey = `${githubReadExecutionScope(ghOptions)}\0${githubRepoIdentityKey(args.ownerRepo)}#${args.prNumber}@${prHeadOid}`
  const memoOptions = { refreshFailed: args.userRefresh }
  try {
    const ids = await prCommitIdsMemo.read(memoKey, loadCommitIds, memoOptions)
    // A full list, or one without the PR's own head, may be cut short and proves nothing.
    if (ids.size >= PR_COMMITS_LIST_LIMIT || !ids.has(prHeadOid) || ids.has(headOid)) {
      return false
    }
    // The list omits heads that were force-pushed away.
    const history = await forcePushHistoryMemo.read(
      memoKey,
      () => readForcePushHistory(args.ownerRepo, args.prNumber, ghOptions),
      memoOptions
    )
    return history.isComplete && !history.earlierHeadOids.has(headOid)
  } catch {
    return false
  }
}
