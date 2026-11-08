import { getGeneratedWorktreeCreateRetryCandidate } from '../../../shared/new-workspace/worktree-create-retry-policy'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { foldGitRefNameCase } from '../../git/repo-branch-conflict'

export const WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS = 100

export function getWorktreeCreateCandidate(value: string, suffix: number): string {
  return suffix === 1 ? value : `${value}-${suffix}`
}

/** Whether `<name>-N` has a local or remote ref under any prefix; scans refs once, on first collision. */
export function createTakenWorktreeSuffixLookup(
  repo: { path: string },
  name: string,
  gitOptions: { wslDistro?: string }
): (suffix: number) => Promise<boolean> {
  let takenSuffixes: Promise<Set<number>> | undefined
  return async (suffix) => {
    if (suffix === 1) {
      return false
    }
    takenSuffixes ??= listTakenWorktreeSuffixes(repo, name, gitOptions)
    return (await takenSuffixes).has(suffix)
  }
}

async function listTakenWorktreeSuffixes(
  repo: { path: string },
  name: string,
  gitOptions: { wslDistro?: string }
): Promise<Set<number>> {
  // A failed scan only loses the skip; the candidate loop still probes every suffix.
  const stdout = await gitExecFileAsync(
    ['for-each-ref', '--format=%(refname)', 'refs/heads/', 'refs/remotes/'],
    { cwd: repo.path, ...gitOptions }
  ).then(
    (result) => result.stdout,
    () => ''
  )
  // Case-folded like branch conflicts.
  const marker = foldGitRefNameCase(`/${name}-`)
  const takenSuffixes = new Set<number>()
  for (const refName of stdout.split(/\r?\n/)) {
    const foldedRefName = foldGitRefNameCase(refName)
    const index = foldedRefName.lastIndexOf(marker)
    const suffix = index === -1 ? '' : foldedRefName.slice(index + marker.length)
    if (/^[1-9]\d*$/.test(suffix)) {
      takenSuffixes.add(Number(suffix))
    }
  }
  return takenSuffixes
}

export function getGeneratedWorktreeCreateCandidate(
  value: string,
  suffix: number,
  exhaustedTiers = 0
): string {
  return getGeneratedWorktreeCreateRetryCandidate(value, suffix - 1, exhaustedTiers + 1)
}

export function getBranchNameOverrideCandidate(
  branchNameOverride: string | undefined,
  suffix: number
): string | undefined {
  return branchNameOverride ? getWorktreeCreateCandidate(branchNameOverride, suffix) : undefined
}
