import { getGeneratedWorktreeCreateRetryCandidate } from '../../../shared/new-workspace/worktree-create-retry-policy'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { foldGitRefNameCase } from '../../git/refs/resolution/branch-namespace-conflict'
import { computeWorktreePath } from '../paths/worktree-logic'
import type { WorktreePathSettings } from '../paths/worktree-path-settings'

export const WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS = 100

export function getWorktreeCreateCandidate(value: string, suffix: number): string {
  return suffix === 1 ? value : `${value}-${suffix}`
}

/** Suffix after the highest taken `<name>-N`, given the last branch the bounded search tried. */
export async function getSuffixAfterHighestTakenBranch(
  repoPath: string,
  lastTriedBranch: string,
  lastTriedSuffix: number,
  gitOptions: { wslDistro?: string }
): Promise<number> {
  const suffixText = `-${lastTriedSuffix}`
  if (!lastTriedBranch.endsWith(suffixText)) {
    return lastTriedSuffix + 1
  }
  const baseName = lastTriedBranch.slice(0, -suffixText.length)
  // A failed listing only loses the jump; the caller still probes every candidate.
  const { stdout } = await gitExecFileAsync(
    [
      'for-each-ref',
      '--ignore-case',
      '--format=%(refname)',
      `refs/heads/${baseName}-*`,
      `refs/remotes/*/${baseName}-*`
    ],
    { cwd: repoPath, ...gitOptions }
  ).catch(() => ({ stdout: '' }))
  const foldedBaseName = foldGitRefNameCase(`/${baseName}`)
  let highest = lastTriedSuffix
  for (const refName of stdout.split(/\r?\n/)) {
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

/** Splits a candidate into the folder pattern's {name} and {salt}; a generated name's retry is a new name with no salt. */
export function getWorktreeFolderNameParts(
  sanitizedName: string,
  candidate: string,
  generated: boolean
): { name: string; salt: string } {
  const salt = candidate.slice(sanitizedName.length)
  return !generated && candidate.startsWith(sanitizedName) && /^(-\d+)?$/.test(salt)
    ? { name: sanitizedName, salt }
    : { name: candidate, salt: '' }
}

/** Maps each retry candidate of one create to its folder path. */
export function worktreeCandidatePath(
  args: { repo: { path: string }; worktreePathSettings: WorktreePathSettings },
  sanitizedName: string,
  generated: boolean
): (candidate: string) => string {
  return (candidate) => {
    const { name, salt } = getWorktreeFolderNameParts(sanitizedName, candidate, generated)
    return computeWorktreePath(name, args.repo.path, args.worktreePathSettings, undefined, salt)
  }
}
