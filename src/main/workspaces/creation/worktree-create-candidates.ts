import { getGeneratedWorktreeCreateRetryCandidate } from '../../../shared/new-workspace/worktree-create-retry-policy'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'

export const WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS = 100

export function getWorktreeCreateCandidate(value: string, suffix: number): string {
  return suffix === 1 ? value : `${value}-${suffix}`
}

/** First `<name>-N` with no local or remote ref under any prefix; the caller still probes it. */
export async function getFreeWorktreeSuffix(
  repo: { path: string },
  name: string,
  gitOptions: { wslDistro?: string }
): Promise<number> {
  // A failed scan only loses the jump; the candidate loop still probes linearly.
  const stdout = await gitExecFileAsync(
    ['for-each-ref', '--format=%(refname)', 'refs/heads/', 'refs/remotes/'],
    { cwd: repo.path, ...gitOptions }
  ).then(
    (result) => result.stdout,
    () => ''
  )
  const marker = `/${name}-`
  const takenSuffixes = new Set<string>()
  for (const refName of stdout.split(/\r?\n/)) {
    const index = refName.lastIndexOf(marker)
    if (index !== -1) {
      takenSuffixes.add(refName.slice(index + marker.length))
    }
  }
  let suffix = 2
  while (takenSuffixes.has(String(suffix))) {
    suffix += 1
  }
  return suffix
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
