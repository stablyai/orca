import type { GitHubRepositoryIdentity as OwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import { isGitUsageExitError } from '../../../../shared/git/commands/git-command-failure-text'
import { offlineGitEnv } from '../../../git/command-runner/git-environment/git-process-env'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { getGitHubApiRepositoryForRemoteUrl } from '../../repositories/github-api-repository-remote-probe'
import { sameOwnerRepo } from './../github-exec-scope'
import type { ImplicitDefaultBranchPRContext } from './implicit-default-branch-pr'
import { lookupPRByNumber } from './pr-number-lookup'
import type { PullRequestLookupData } from './pull-request-lookup-data'
import { isGitObjectId } from './rest-stack-metadata-validation'
import { getReviewBranchSource } from './tracked-upstream-branch'

type NumberLookup = Omit<Parameters<typeof lookupPRByNumber>[0], 'candidates' | 'number'>
type NumberLookupResult = Awaited<ReturnType<typeof lookupPRByNumber>>

export type CheckedOutPR = {
  number: number
  /** Null when the number belongs to a repository this lookup cannot or must not read. */
  repo: OwnerRepo | null
  /** Where the PR's head sits in the local branch; null means the branch does not hold this PR. */
  locate: (data: PullRequestLookupData) => Promise<'tip' | 'below-tip' | null>
  /** Whether the same-named remote branch, as last fetched or pushed, holds the PR's commits. */
  isPublished: (data: PullRequestLookupData) => Promise<boolean>
}

/**
 * The pull request `gh pr checkout` recorded for this branch. A reused branch name keeps the old
 * number, so it is a lead to prove against the branch's commits, never an answer by itself.
 */
export async function readCheckedOutPR(
  branch: ImplicitDefaultBranchPRContext,
  options: { exactRepository?: OwnerRepo; userRefresh?: boolean }
): Promise<CheckedOutPR | null> {
  const { repoPath, branchName, connectionId, localGitOptions } = branch
  const tracked = await getReviewBranchSource(
    repoPath,
    branchName,
    connectionId,
    localGitOptions,
    options.userRefresh === true
  ).then(
    (source) => source.trackedPullRequest,
    () => undefined
  )
  if (!tracked) {
    return null
  }
  // Git fetches from a remote's first URL, so only that repository numbers the pull request.
  const repo = await getGitHubApiRepositoryForRemoteUrl(
    repoPath,
    tracked.urls[0],
    connectionId,
    localGitOptions
  )
  return {
    number: tracked.number,
    repo: options.exactRepository && !sameOwnerRepo(options.exactRepository, repo) ? null : repo,
    locate: (data) => locatePRHead(branch, tracked.remoteName, data),
    isPublished: async ({ headRefOid }) => {
      const refs = [...new Set([tracked.remoteName, 'origin'])].map(
        (remote) => `refs/remotes/${remote}/${branchName}`
      )
      return (await refsContaining(branch, headRefOid ?? '', refs)).size > 0
    }
  }
}

/** The refs, with their commits, that hold `commit`; none when this repository lacks it. */
async function refsContaining(
  { repoPath, localGitOptions }: ImplicitDefaultBranchPRContext,
  commit: string,
  refs: string[]
): Promise<Map<string, string>> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['for-each-ref', `--contains=${commit}`, '--format=%(refname)%00%(objectname)', ...refs],
      // A partial clone must not go to the network for a commit it lacks.
      { cwd: repoPath, ...localGitOptions, env: offlineGitEnv() }
    )
    return new Map(
      stdout
        .split(/\r?\n/)
        .filter(Boolean)
        .map((row): [string, string] => {
          const [ref, oid = ''] = row.split('\0')
          return [ref, oid]
        })
    )
  } catch (error) {
    // Git exits 129 when the commit is not in this repository; anything else proves nothing.
    if (isGitUsageExitError(error)) {
      return new Map()
    }
    throw error
  }
}

async function locatePRHead(
  branch: ImplicitDefaultBranchPRContext,
  trackedRemote: string,
  { headRefOid, baseRefName, state }: PullRequestLookupData
): Promise<'tip' | 'below-tip' | null> {
  if (!isGitObjectId(headRefOid)) {
    return null
  }
  const { branchName } = branch
  const branchRef = `refs/heads/${branchName}`
  const baseRefs = [...new Set([trackedRemote, 'origin', 'upstream'])].flatMap((remote) => [
    `refs/remotes/${remote}/HEAD`,
    ...(baseRefName ? [`refs/remotes/${remote}/${baseRefName}`] : [])
  ])
  if (baseRefName && baseRefName !== branchName) {
    baseRefs.push(`refs/heads/${baseRefName}`)
  }
  const holders = await refsContaining(branch, headRefOid, [branchRef, ...baseRefs])
  const tip = holders.get(branchRef)
  if (tip === undefined || tip.toLowerCase() === headRefOid.toLowerCase()) {
    return tip === undefined ? null : 'tip'
  }
  // Work on top of a merged PR, or of commits already in the base, is no longer that PR.
  return state.toUpperCase() === 'MERGED' || baseRefs.some((ref) => holders.has(ref))
    ? null
    : 'below-tip'
}

/** The recorded PR when its head is proven and sits closer to the branch tip than `found`. */
export async function lookupCheckedOutPR(
  branch: ImplicitDefaultBranchPRContext,
  found: PullRequestLookupData | null,
  lookup: NumberLookup & { policy: NonNullable<NumberLookup['policy']> }
): Promise<NumberLookupResult | null> {
  const { checkedOut } = branch
  const repo = checkedOut?.repo
  if (!checkedOut || !repo || (found && (await checkedOut.locate(found)) === 'tip')) {
    return null
  }
  const { policy, ...unfiltered } = lookup
  const refusedByName = !found && policy.rejectedPRUrls.size > 0
  // The branch-name policy would refuse a fork's head for not being on origin.
  const recorded = await lookupPRByNumber({
    ...unfiltered,
    candidates: [repo],
    number: checkedOut.number
  })
  if (!recorded.data) {
    return null
  }
  const place = await checkedOut.locate(recorded.data)
  // A PR published from this branch can move ahead of it; the fork's PR must not take its place.
  if (
    !place ||
    (refusedByName && place === 'below-tip' && (await checkedOut.isPublished(recorded.data)))
  ) {
    policy.reject(recorded.data, repo)
    return null
  }
  return !found || place === 'tip' || (await isNewerHead(branch, recorded.data, found))
    ? recorded
    : null
}

async function isNewerHead(
  { repoPath, localGitOptions }: ImplicitDefaultBranchPRContext,
  recorded: PullRequestLookupData,
  found: PullRequestLookupData
): Promise<boolean> {
  if (recorded.headRefOid === found.headRefOid) {
    return false
  }
  // Both heads were just found in the local branch, so this only orders them.
  const { stdout } = await gitExecFileAsync(
    ['rev-list', '--max-count=1', `${found.headRefOid}..${recorded.headRefOid}`],
    { cwd: repoPath, ...localGitOptions }
  )
  return stdout.trim() !== ''
}
