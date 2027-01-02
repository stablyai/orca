import { getGeneratedWorktreeCreateRetryCandidate } from '#shared/new-workspace/worktree-create-retry-policy'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { foldGitRefNameCase } from '../../git/refs/resolution/branch-namespace-conflict'

export const WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS = 100

export function getWorktreeCreateCandidate(value: string, suffix: number): string {
  return suffix === 1 ? value : `${value}-${suffix}`
}

/** Suffix after the highest taken `<name>-N`, given the last branch the bounded search tried. */
export async function getSuffixAfterHighestTakenBranch(
  repos: readonly { path: string; gitOptions: { wslDistro?: string } }[],
  lastTriedBranch: string,
  lastTriedSuffix: number
): Promise<number> {
  const suffixText = `-${lastTriedSuffix}`
  if (!lastTriedBranch.endsWith(suffixText)) {
    return lastTriedSuffix + 1
  }
  const baseName = lastTriedBranch.slice(0, -suffixText.length)
  // A failed listing only loses the jump; the caller still probes every candidate.
  const listings = await Promise.all(
    repos.map(({ path, gitOptions }) =>
      gitExecFileAsync(
        [
          'for-each-ref',
          '--ignore-case',
          '--format=%(refname)',
          `refs/heads/${baseName}-*`,
          `refs/remotes/*/${baseName}-*`
        ],
        { cwd: path, ...gitOptions }
      ).catch(() => ({ stdout: '' }))
    )
  )
  const foldedBaseName = foldGitRefNameCase(`/${baseName}`)
  let highest = lastTriedSuffix
  for (const refName of listings.flatMap(({ stdout }) => stdout.split(/\r?\n/))) {
    // Nine digits keep the result an exact integer.
    const match = /^(.+)-(\d{1,9})$/.exec(refName)
    if (match && foldGitRefNameCase(match[1]).endsWith(foldedBaseName)) {
      highest = Math.max(highest, Number(match[2]))
    }
  }
  return highest + 1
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
