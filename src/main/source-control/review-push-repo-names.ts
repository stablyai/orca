import { getReviewBranchSource } from '../github/client/lookup/tracked-upstream-branch'
import type { HostedReviewLocalGitOptions } from './hosted-review-git-options'

export type ReviewPushRepoArgs = {
  repoPath: string
  branchName: string
  connectionId?: string | null
  localGitOptions: HostedReviewLocalGitOptions
}

export function normalizedRepoFullName(
  repo: { full_name?: string | null } | null | undefined
): string | null {
  return repo?.full_name?.trim().toLowerCase() || null
}

/** Lowercased owner/repo names the branch pushes to, or null when any push URL is unreadable. */
export async function readReviewPushRepoNames(
  args: ReviewPushRepoArgs,
  toFullName: (url: string) => string | null | Promise<string | null>
): Promise<readonly string[] | null> {
  try {
    const source = await getReviewBranchSource(
      args.repoPath,
      args.branchName,
      args.connectionId,
      args.localGitOptions
    )
    const names: string[] = []
    for (const url of source.urls) {
      const name = await toFullName(url)
      if (!name) {
        return null
      }
      names.push(name.toLowerCase())
    }
    return names
  } catch {
    return null
  }
}
