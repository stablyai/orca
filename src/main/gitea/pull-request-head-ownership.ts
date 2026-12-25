import {
  normalizedRepoFullName,
  readReviewPushRepoNames,
  type ReviewPushRepoArgs
} from '../source-control/review-push-repo-names'
import { mapGiteaPullRequestState, type RawGiteaPullRequest } from './pull-request-mappers'
import { parseGiteaRepoRef } from './repository-ref'

type BranchHeadOwnershipArgs = ReviewPushRepoArgs & {
  linkedPRNumber?: number | null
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

/** An open PR wins, then the branch name's latest use: a comment on an old PR reorders the listing. */
function currentPullRequest(
  owned: readonly RawGiteaPullRequest[]
): RawGiteaPullRequest | undefined {
  return (
    owned.find(isOpenOrDraft) ??
    owned.toSorted((left, right) => (right.number ?? 0) - (left.number ?? 0))[0]
  )
}

/** Gitea names a fork's head without its owner, so a branch name alone can match a stranger's PR. */
export async function findOwnedBranchPullRequest(
  pulls: readonly RawGiteaPullRequest[],
  args: BranchHeadOwnershipArgs
): Promise<RawGiteaPullRequest | undefined> {
  const matching = pulls.filter((raw) => matchesBranch(raw, args.branchName))
  if (matching.length === 0) {
    return undefined
  }
  // The linked PR wins, as on GitHub and Bitbucket.
  const linked =
    args.linkedPRNumber != null
      ? matching.find((raw) => raw.number === args.linkedPRNumber)
      : undefined
  if (linked) {
    return linked
  }
  if (matching.every((raw) => !isFromFork(raw))) {
    return currentPullRequest(matching)
  }
  const pushesTo = await readReviewPushRepoNames(args, giteaFullName)
  if (pushesTo !== null) {
    const owned = matching.filter((raw) => {
      if (!isFromFork(raw)) {
        return true
      }
      const head = normalizedRepoFullName(raw.head?.repo)
      return head !== null && pushesTo.includes(head)
    })
    return currentPullRequest(owned)
  }
  // An unreadable push source proves nothing; never promote an unverified fork PR over a newer one.
  return matching.find((raw) => !isFromFork(raw) && isOpenOrDraft(raw)) ?? matching[0]
}

function giteaFullName(url: string): string | null {
  const repo = parseGiteaRepoRef(url)
  return repo ? `${repo.owner}/${repo.repo}` : null
}
