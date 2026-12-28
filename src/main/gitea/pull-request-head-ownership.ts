import {
  normalizedRepoFullName,
  readReviewPushRepoNames,
  type ReviewPushRepoArgs
} from '../source-control/review-push-repo-names'
import { mapGiteaPullRequestState, type RawGiteaPullRequest } from './pull-request-mappers'
import { parseGiteaRepoRef } from './repository-ref'

export type BranchHeadOwnershipArgs = {
  branchName: string
  linkedPRNumber?: number | null
  getPushRepoNames: () => Promise<readonly string[] | null>
}

function isOpenOrDraft(raw: RawGiteaPullRequest): boolean {
  return ['open', 'draft'].includes(mapGiteaPullRequestState(raw))
}

function isFromFork(raw: RawGiteaPullRequest): boolean {
  const base = normalizedRepoFullName(raw.base?.repo)
  const head = normalizedRepoFullName(raw.head?.repo)
  // Gitea sends a null head repository for a deleted or unreadable fork.
  return base !== null && (head ? head !== base : raw.head?.repo === null)
}

export function matchesBranch(raw: RawGiteaPullRequest, branchName: string): boolean {
  const ref = raw.head?.ref?.trim()
  if (ref === branchName) {
    return true
  }
  const label = raw.head?.label?.trim()
  return label === branchName || label?.endsWith(`:${branchName}`) === true
}

type BranchPullRequests = {
  current?: RawGiteaPullRequest
  /** Replaces a merged `current` that belongs to an earlier use of the branch name. */
  newerClosed?: RawGiteaPullRequest
  /** `current` is a fork's PR, and the branch's push repository could not be read. */
  isUnverifiedFork?: boolean
}

/** An open PR wins, then the latest merge. PR numbers decide: a comment on an old PR reorders the listing. */
function selectCurrent(owned: readonly RawGiteaPullRequest[]): BranchPullRequests {
  const open = owned.find(isOpenOrDraft)
  if (open) {
    return { current: open }
  }
  const newestFirst = owned.toSorted((left, right) => (right.number ?? 0) - (left.number ?? 0))
  const newest = newestFirst[0]
  const merged = newestFirst.find((raw) => mapGiteaPullRequestState(raw) === 'merged')
  return merged && merged !== newest
    ? { current: merged, newerClosed: newest }
    : { current: newest }
}

/** Gitea names a fork's head without its owner, so a branch name alone can match a stranger's PR. */
export async function findOwnedBranchPullRequests(
  pulls: readonly RawGiteaPullRequest[],
  args: BranchHeadOwnershipArgs
): Promise<BranchPullRequests> {
  const matching = pulls.filter((raw) => matchesBranch(raw, args.branchName))
  if (matching.length === 0) {
    return {}
  }
  // The linked PR wins, as on GitHub and Bitbucket.
  const linked =
    args.linkedPRNumber != null
      ? matching.find((raw) => raw.number === args.linkedPRNumber)
      : undefined
  if (linked) {
    return { current: linked }
  }
  if (matching.every((raw) => !isFromFork(raw))) {
    return selectCurrent(matching)
  }
  const pushesTo = await args.getPushRepoNames()
  if (pushesTo !== null) {
    const owned = matching.filter((raw) => {
      if (!isFromFork(raw)) {
        return true
      }
      const head = normalizedRepoFullName(raw.head?.repo)
      return head !== null && pushesTo.includes(head)
    })
    return selectCurrent(owned)
  }
  // An unreadable push source proves nothing; never promote an unverified fork PR over a newer one.
  const current = matching.find((raw) => !isFromFork(raw) && isOpenOrDraft(raw)) ?? matching[0]
  return { current, isUnverifiedFork: isFromFork(current) }
}

export function createGiteaPushRepoLookup(
  args: ReviewPushRepoArgs
): BranchHeadOwnershipArgs['getPushRepoNames'] {
  let lookup: Promise<readonly string[] | null> | undefined
  return () => (lookup ??= readReviewPushRepoNames(args, giteaFullName))
}

function giteaFullName(url: string): string | null {
  const repo = parseGiteaRepoRef(url)
  return repo ? `${repo.owner}/${repo.repo}` : null
}
