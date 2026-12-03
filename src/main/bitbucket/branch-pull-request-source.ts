import {
  normalizedRepoFullName,
  readReviewPushRepoNames,
  type ReviewPushRepoArgs
} from '../source-control/review-push-repo-names'
import type { RawBitbucketPullRequest } from './pull-request-mappers'
import { parseBitbucketRepoRef } from './repository-ref'

type ReadNewest = (
  sourceFilters: readonly string[],
  pageLength: number
) => Promise<readonly RawBitbucketPullRequest[]>

// Bitbucket's largest pull request page; `~` matches substrings, so results are re-checked.
const OWNED_SOURCE_PAGE_LENGTH = 50

function escapeBitbucketQueryString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** Bitbucket filters by branch name across forks, so the newest match can be a stranger's PR. */
export async function findOwnedBranchPullRequest(
  readNewest: ReadNewest,
  args: ReviewPushRepoArgs
): Promise<RawBitbucketPullRequest | undefined> {
  const branchFilter = `source.branch.name = "${escapeBitbucketQueryString(args.branchName)}"`
  const [raw] = await readNewest([branchFilter], 1)
  // Bitbucket's `full_name =` filter is case-sensitive, so keep the API's own casing for the base.
  const baseName = raw?.destination?.repository?.full_name?.trim()
  if (!raw || !baseName) {
    return raw
  }
  const base = baseName.toLowerCase()
  const source = normalizedRepoFullName(raw.source?.repository)
  // A null source repository is a deleted or unreadable fork.
  const fromFork = source ? source !== base : raw.source?.repository === null
  if (!fromFork) {
    return raw
  }
  const pushesTo = await readReviewPushRepoNames(args, bitbucketFullName)
  // An unreadable push source proves nothing; keep the name match.
  if (!pushesTo || (source && pushesTo.includes(source))) {
    return raw
  }
  // Remote URL casing is not authoritative, so push repos use the case-insensitive `~` operator.
  const forkNames = [...new Set(pushesTo)].filter((name) => name !== base)
  const repoFilter = [
    `source.repository.full_name = "${escapeBitbucketQueryString(baseName)}"`,
    ...forkNames.map(
      (name) => `source.repository.full_name ~ "${escapeBitbucketQueryString(name)}"`
    )
  ].join(' OR ')
  const owned = new Set([base, ...forkNames])
  const candidates = await readNewest([branchFilter, `(${repoFilter})`], OWNED_SOURCE_PAGE_LENGTH)
  return candidates.find((pull) => {
    const name = normalizedRepoFullName(pull.source?.repository)
    return name !== null && owned.has(name)
  })
}

function bitbucketFullName(url: string): string | null {
  const repo = parseBitbucketRepoRef(url)
  return repo ? `${repo.workspace}/${repo.repoSlug}` : null
}
