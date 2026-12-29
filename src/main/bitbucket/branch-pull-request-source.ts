import {
  normalizedRepoFullName,
  readReviewPushRepoNames,
  type ReviewPushRepoArgs
} from '../source-control/review-push-repo-names'
import { mapBitbucketPullRequestState, type RawBitbucketPullRequest } from './pull-request-mappers'
import { resolveBitbucketRepoRef } from './repository-ref'

type ReadNewest = (
  sourceFilters: readonly string[],
  pageLength: number
) => Promise<readonly RawBitbucketPullRequest[]>

type BranchPullRequest = RawBitbucketPullRequest & {
  /** A fork's PR, while the branch's push repository could not be read. */
  isUnverifiedFork?: boolean
}

// Bitbucket's largest pull request page; `~` matches substrings, so results are re-checked.
const OWNED_SOURCE_PAGE_LENGTH = 50
const RECENT_PAGE_LENGTH = 10

function isOpen(raw: RawBitbucketPullRequest): boolean {
  return mapBitbucketPullRequestState(raw.state) === 'open'
}

function isFromFork(raw: RawBitbucketPullRequest, base: string): boolean {
  const source = normalizedRepoFullName(raw.source?.repository)
  // A null source repository is a deleted or unreadable fork.
  return source ? source !== base : raw.source?.repository === null
}

function escapeBitbucketQueryString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** Bitbucket filters by branch name across forks, so the newest match can be a stranger's PR. */
export async function findOwnedBranchPullRequest(
  readNewest: ReadNewest,
  args: ReviewPushRepoArgs
): Promise<BranchPullRequest | null> {
  const branchFilter = `source.branch.name = "${escapeBitbucketQueryString(args.branchName)}"`
  const recent = await readNewest([branchFilter], RECENT_PAGE_LENGTH)
  if (recent.length === 0) {
    return null
  }
  // Bitbucket's `full_name =` filter is case-sensitive, so keep the API's own casing for the base.
  const baseName =
    recent
      .map((pull) => pull.destination?.repository?.full_name?.trim())
      .find((name): name is string => Boolean(name)) ?? null
  if (!baseName) {
    const open = recent.find(isOpen)
    if (open) {
      return open
    }
    return recent.length < RECENT_PAGE_LENGTH
      ? recent[0]
      : ((await readNewest([branchFilter, 'state = "OPEN"'], 1))[0] ?? recent[0])
  }
  const base = baseName.toLowerCase()
  const firstOpen = recent.find(isOpen)
  if (firstOpen && !isFromFork(firstOpen, base)) {
    return firstOpen
  }
  if (recent.length < RECENT_PAGE_LENGTH && recent.every((pull) => !isFromFork(pull, base))) {
    return recent[0]
  }

  const pushesTo = await readReviewPushRepoNames(args, (url) => bitbucketFullName(url, args))
  if (pushesTo === null) {
    // An unreadable push source proves nothing; only promote proven base-repo open PRs.
    const baseOpenInRecent = recent.find((pull) => !isFromFork(pull, base) && isOpen(pull))
    if (baseOpenInRecent) {
      return baseOpenInRecent
    }
    if (recent.length === RECENT_PAGE_LENGTH) {
      const baseFilter = `source.repository.full_name = "${escapeBitbucketQueryString(baseName)}"`
      const baseOpen = (await readNewest([branchFilter, baseFilter, 'state = "OPEN"'], 1))[0]
      if (baseOpen && !isFromFork(baseOpen, base) && isOpen(baseOpen)) {
        return baseOpen
      }
    }
    return { ...recent[0], isUnverifiedFork: isFromFork(recent[0], base) }
  }

  // Remote URL casing is not authoritative, so push repos use the case-insensitive `~` operator.
  const forkNames = [...new Set(pushesTo)].filter((name) => name !== base)
  const owned = new Set([base, ...forkNames])
  const isOwned = (pull: RawBitbucketPullRequest): boolean => {
    if (!isFromFork(pull, base)) {
      return true
    }
    const name = normalizedRepoFullName(pull.source?.repository)
    return name !== null && owned.has(name)
  }
  const ownedInRecent = recent.filter(isOwned)
  const ownedOpenInRecent = ownedInRecent.find(isOpen)
  if (ownedOpenInRecent) {
    return ownedOpenInRecent
  }
  if (recent.length < RECENT_PAGE_LENGTH) {
    return ownedInRecent[0] ?? null
  }
  const repoFilter = [
    `source.repository.full_name = "${escapeBitbucketQueryString(baseName)}"`,
    ...forkNames.map(
      (name) => `source.repository.full_name ~ "${escapeBitbucketQueryString(name)}"`
    )
  ].join(' OR ')
  const openCandidates = await readNewest(
    [branchFilter, `(${repoFilter})`, 'state = "OPEN"'],
    OWNED_SOURCE_PAGE_LENGTH
  )
  const ownedOpen = openCandidates.find((pull) => isOwned(pull) && isOpen(pull))
  if (ownedOpen) {
    return ownedOpen
  }
  if (ownedInRecent[0]) {
    return ownedInRecent[0]
  }
  const candidates = await readNewest([branchFilter, `(${repoFilter})`], OWNED_SOURCE_PAGE_LENGTH)
  return candidates.find(isOwned) ?? null
}

async function bitbucketFullName(url: string, args: ReviewPushRepoArgs): Promise<string | null> {
  const repo = await resolveBitbucketRepoRef(url, {
    repoPath: args.repoPath,
    connectionId: args.connectionId,
    wslDistro: args.localGitOptions.wslDistro
  })
  return repo ? `${repo.workspace}/${repo.repoSlug}` : null
}
