import { getReviewBranchSource } from '../github/client/lookup/tracked-upstream-branch'
import type { HostedReviewLocalGitOptions } from '../source-control/hosted-review-git-options'
import type { RawGiteaPullRequest } from './pull-request-mappers'
import { parseGiteaRepoRef } from './repository-ref'

type BranchHeadOwnershipArgs = {
  repoPath: string
  branchName: string
  linkedPRNumber?: number | null
  connectionId?: string | null
  localGitOptions: HostedReviewLocalGitOptions
}

export function matchesBranch(raw: RawGiteaPullRequest, branchName: string): boolean {
  const ref = raw.head?.ref?.trim()
  if (ref === branchName) {
    return true
  }
  const label = raw.head?.label?.trim()
  return label === branchName || label?.endsWith(`:${branchName}`) === true
}

function repoName(repo: { full_name?: string | null } | null | undefined): string | null {
  return repo?.full_name?.trim().toLowerCase() || null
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
    const base = repoName(raw.base?.repo)
    const head = repoName(raw.head?.repo)
    // Gitea sends a null head repository for a deleted or unreadable fork.
    const fromFork = base !== null && (head ? head !== base : raw.head?.repo === null)
    if (!fromFork || (args.linkedPRNumber != null && raw.number === args.linkedPRNumber)) {
      return raw
    }
    const pushesTo = await (pushRepos ??= readPushRepoNames(args))
    // An unreadable push source proves nothing; keep the name match.
    if (!pushesTo || pushesTo.some((name) => (head ? name === head : name !== base))) {
      return raw
    }
  }
  return undefined
}

async function readPushRepoNames(args: BranchHeadOwnershipArgs): Promise<readonly string[] | null> {
  try {
    const source = await getReviewBranchSource(
      args.repoPath,
      args.branchName,
      args.connectionId,
      args.localGitOptions
    )
    const names: string[] = []
    for (const url of source.urls) {
      const repo = parseGiteaRepoRef(url)
      if (!repo) {
        return null
      }
      names.push(`${repo.owner}/${repo.repo}`.toLowerCase())
    }
    return names
  } catch {
    return null
  }
}
