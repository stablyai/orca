import {
  normalizedRepoFullName,
  readReviewPushRepoNames,
  type ReviewPushRepoArgs
} from '../source-control/review-push-repo-names'
import type { RawGiteaPullRequest } from './pull-request-mappers'
import { parseGiteaRepoRef } from './repository-ref'

type BranchHeadOwnershipArgs = ReviewPushRepoArgs & {
  linkedPRNumber?: number | null
}

export function matchesBranch(raw: RawGiteaPullRequest, branchName: string): boolean {
  const ref = raw.head?.ref?.trim()
  if (ref === branchName) {
    return true
  }
  const label = raw.head?.label?.trim()
  return label === branchName || label?.endsWith(`:${branchName}`) === true
}

/** Gitea names a fork's head without its owner, so a branch name alone can match a stranger's PR. */
export async function findOwnedBranchPullRequest(
  pulls: readonly RawGiteaPullRequest[],
  args: BranchHeadOwnershipArgs
): Promise<RawGiteaPullRequest | undefined> {
  let pushRepos: Promise<readonly string[] | null> | undefined
  for (const raw of pulls) {
    if (!matchesBranch(raw, args.branchName)) {
      continue
    }
    const base = normalizedRepoFullName(raw.base?.repo)
    const head = normalizedRepoFullName(raw.head?.repo)
    // Gitea sends a null head repository for a deleted or unreadable fork.
    const fromFork = base !== null && (head ? head !== base : raw.head?.repo === null)
    if (!fromFork || (args.linkedPRNumber != null && raw.number === args.linkedPRNumber)) {
      return raw
    }
    const pushesTo = await (pushRepos ??= readReviewPushRepoNames(args, giteaFullName))
    // An unreadable push source proves nothing; keep the name match.
    if (!pushesTo || pushesTo.some((name) => (head ? name === head : name !== base))) {
      return raw
    }
  }
  return undefined
}

function giteaFullName(url: string): string | null {
  const repo = parseGiteaRepoRef(url)
  return repo ? `${repo.owner}/${repo.repo}` : null
}
