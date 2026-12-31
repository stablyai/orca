import type { GitHubRepositoryIdentity as OwnerRepo } from '#shared/github/repositories/repository-identity'
import { branchHeadKey, secondaryHeadReaders } from './branch-review-heads'
import { lookupCheckedOutPR, readCheckedOutPR } from './checked-out-pull-request'
import type { ImplicitDefaultBranchPRContext } from './implicit-default-branch-pr'
import { lookupPRByBranchName } from './pr-branch-lookup'
import { lookupPRByNumber } from './pr-number-lookup'
import type {
  GitHubPRBranchLookupOptions,
  PullRequestLookupData,
  PullRequestLookupPolicy
} from './pull-request-lookup-data'

type NumberLookup = Omit<Parameters<typeof lookupPRByNumber>[0], 'number' | 'policy'>
type FilteredLookup = NumberLookup & { policy: PullRequestLookupPolicy }

export type FoundPR = {
  data: PullRequestLookupData
  dataRepo: OwnerRepo | null
  /** Where the branch was looked for, when the PR itself does not name its head repository. */
  headRepo: OwnerRepo | null
  byNumber: boolean
}

export type PRSearch = {
  found: FoundPR | null
  errors: readonly unknown[]
  /** The PR may be in a repository this search could not read. */
  repositoryUnread: boolean
}

export const NOTHING_FOUND: PRSearch = { found: null, errors: [], repositoryUnread: false }

export async function findLinkedPR(
  number: number,
  lookup: NumberLookup,
  headRepo: OwnerRepo | null
): Promise<PRSearch> {
  const { data, dataRepo } = await lookupPRByNumber({
    ...lookup,
    number,
    reads: { ...lookup.reads, batchSidebar: true }
  })
  return { ...NOTHING_FOUND, found: data && { data, dataRepo, headRepo, byNumber: true } }
}

/**
 * Looks on origin's same-named branch, then on the other places the branch may be pushed to. The PR
 * `gh pr checkout` recorded can still replace that answer. Fills in the context the policy judges by.
 */
export async function findPROfBranch(
  context: ImplicitDefaultBranchPRContext,
  lookup: FilteredLookup,
  options: GitHubPRBranchLookupOptions
): Promise<PRSearch> {
  const { branchName, originHeadRepo, repoPath, connectionId, localGitOptions } = context
  context.checkedOut = await readCheckedOutPR(context, options)
  const errors: unknown[] = []
  let repositoryUnread = false
  const lookUpHead = async (
    headRepo: OwnerRepo | null,
    headBranchName: string
  ): Promise<FoundPR | null> => {
    const answer = await lookupPRByBranchName({ ...lookup, headRepo, branchName: headBranchName })
    if ('pendingError' in answer) {
      errors.push(answer.pendingError)
      // A remembered number may belong to the repository that could not be read.
      repositoryUnread ||= headRepo !== null
    }
    const { data, dataRepo } = answer
    return data && { data, dataRepo, headRepo, byNumber: false }
  }

  let found = await lookUpHead(originHeadRepo, branchName)
  const triedHeads = new Set(originHeadRepo ? [branchHeadKey(originHeadRepo, branchName)] : [])
  // Manual refresh re-reads this worktree's branch Git config, not owner/repo identity.
  const headArgs = [repoPath, branchName, connectionId, localGitOptions] as const
  const userRefresh = options.userRefresh === true
  for (const readHead of secondaryHeadReaders(headArgs, originHeadRepo, userRefresh)) {
    if (found) {
      break
    }
    const head = await readHead()
    if (head === 'unresolved-repository') {
      repositoryUnread = true
      continue
    }
    const key = head && branchHeadKey(head.headRepo, head.branch.branchName)
    if (!head || !key || triedHeads.has(key)) {
      continue
    }
    triedHeads.add(key)
    context.secondaryHeads.push(head)
    found = await lookUpHead(head.headRepo, head.branch.branchName)
  }
  const recorded = await lookupCheckedOutPR(context, found?.data ?? null, lookup)
  if (recorded) {
    const { data, dataRepo } = recorded
    found = data && { data, dataRepo, headRepo: originHeadRepo, byNumber: true }
  }
  return { found, errors, repositoryUnread }
}

/** Reads the PR this workspace showed before. `hidden` is the merged PR its branch just led to. */
export async function findRememberedPR(
  number: number,
  context: ImplicitDefaultBranchPRContext,
  lookup: FilteredLookup,
  search: PRSearch,
  hidden: FoundPR | null
): Promise<FoundPR | null> {
  // PR numbers are per repository, so a remembered number is re-read only where it was just hidden.
  const hiddenRepo = hidden?.data.number === number ? hidden.dataRepo : null
  if (
    // The recorded number was refused in its own repository, or that repository is not to be read.
    number === context.checkedOut?.number ||
    (search.repositoryUnread && !hiddenRepo)
  ) {
    return null
  }
  const { data, dataRepo } = await lookupPRByNumber({
    ...lookup,
    candidates: hiddenRepo ? [hiddenRepo] : lookup.candidates,
    number
  })
  return data && (!hiddenRepo || data.number === number)
    ? { data, dataRepo, headRepo: context.originHeadRepo, byNumber: true }
    : null
}
