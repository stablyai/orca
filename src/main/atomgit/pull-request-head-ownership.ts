import {
  readReviewPushRepoNames,
  type ReviewPushRepoArgs
} from '../source-control/review-push-repo-names'
import { mapAtomGitPullRequestState, type RawAtomGitPullRequest } from './pull-request-mappers'
import { parseAtomGitRepoRef } from './repository-ref'

type BranchHeadOwnershipArgs = ReviewPushRepoArgs & {
  linkedPRNumber?: number | null
}

/** AtomGit head/base repositories carry `path`, not GitHub's `full_name`. */
function normalizedAtomGitRepoFullName(
  repo: { path?: string | null; name?: string | null } | null | undefined
): string | null {
  const path = repo?.path?.trim()
  return path ? path : null
}

function isOpenOrDraft(raw: RawAtomGitPullRequest): boolean {
  return ['open', 'draft'].includes(mapAtomGitPullRequestState(raw))
}

function isFromFork(raw: RawAtomGitPullRequest): boolean {
  const base = normalizedAtomGitRepoFullName(raw.base?.repo)
  const head = normalizedAtomGitRepoFullName(raw.head?.repo)
  // AtomGit sends a null head repository for a deleted or unreadable fork.
  return base !== null && (head ? head !== base : raw.head?.repo === null)
}

export function matchesBranch(raw: RawAtomGitPullRequest, branchName: string): boolean {
  const ref = raw.head?.ref?.trim()
  return ref === branchName
}

/** AtomGit names a fork's head with its repository path, so match ownership the same way as Gitea. */
export async function findOwnedBranchPullRequestInList(
  pulls: readonly RawAtomGitPullRequest[],
  args: BranchHeadOwnershipArgs
): Promise<RawAtomGitPullRequest | undefined> {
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
    return matching.find(isOpenOrDraft) ?? matching[0]
  }
  const pushesTo = await readReviewPushRepoNames(args, atomGitFullName)
  if (pushesTo !== null) {
    const owned = matching.filter((raw) => {
      if (!isFromFork(raw)) {
        return true
      }
      const head = normalizedAtomGitRepoFullName(raw.head?.repo)
      return head !== null && pushesTo.includes(head)
    })
    return owned.find(isOpenOrDraft) ?? owned[0]
  }
  // An unreadable push source proves nothing; never promote an unverified fork PR over a newer one.
  return matching.find((raw) => !isFromFork(raw) && isOpenOrDraft(raw)) ?? matching[0]
}

function atomGitFullName(url: string): string | null {
  const repo = parseAtomGitRepoRef(url)
  return repo ? `${repo.owner}/${repo.repo}` : null
}
