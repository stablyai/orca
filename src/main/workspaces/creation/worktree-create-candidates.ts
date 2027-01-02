import { getGeneratedWorktreeCreateRetryCandidate } from '#shared/new-workspace/worktree-create-retry-policy'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { foldGitRefNameCase } from '../../git/refs/resolution/branch-namespace-conflict'
import type { BranchConflictKind } from '../../git/refs/resolution/repo-branch-conflict'

export type CompanionRepo = { path: string; baseBranch?: string }

export const WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS = 100

export function getWorktreeCreateCandidate(value: string, suffix: number): string {
  return suffix === 1 ? value : `${value}-${suffix}`
}

/** A failed listing counts as no refs. */
async function listRefs(
  options: { cwd: string; wslDistro?: string },
  patterns: string[]
): Promise<string> {
  const { stdout } = await gitExecFileAsync(
    ['for-each-ref', '--ignore-case', '--format=%(refname)', ...patterns],
    options
  ).catch(() => ({ stdout: '' }))
  return stdout
}

/** Starting from the branch of the same name continues it, so the create keeps that name. */
function continuesBaseBranch(branchName: string, baseBranch = ''): boolean {
  return `/${baseBranch}`.endsWith(`/${branchName}`)
}

/** Whether another repo of the workspace already has the branch; an unreadable one fails at its own checkout. */
export async function findCompanionBranchConflict(
  companions: readonly CompanionRepo[],
  branchName: string,
  baseBranch: string
): Promise<BranchConflictKind | null> {
  if (continuesBaseBranch(branchName, baseBranch)) {
    return null
  }
  const listings = await Promise.all(
    companions.map(({ path, baseBranch: companionBase }) =>
      listRefs({ cwd: path }, [
        `refs/heads/${branchName}`,
        ...(continuesBaseBranch(branchName, companionBase)
          ? []
          : [`refs/remotes/*/${branchName}`, `refs/remotes/*/${branchName}/**`])
      ])
    )
  )
  const taken = listings.join('')
  return taken ? (taken.includes('refs/heads/') ? 'local' : 'remote') : null
}

/** Suffix after the highest taken `<name>-N`, given the last branch the bounded search tried. */
export async function getSuffixAfterHighestTakenBranch(
  repoPath: string,
  lastTriedBranch: string,
  lastTriedSuffix: number,
  gitOptions: { wslDistro?: string },
  companions: readonly CompanionRepo[]
): Promise<number> {
  const suffixText = `-${lastTriedSuffix}`
  if (!lastTriedBranch.endsWith(suffixText)) {
    return lastTriedSuffix + 1
  }
  const baseName = lastTriedBranch.slice(0, -suffixText.length)
  // A failed listing only loses the jump; the caller still probes every candidate.
  const listings = await Promise.all(
    [{ cwd: repoPath, ...gitOptions }, ...companions.map(({ path }) => ({ cwd: path }))].map(
      (options) => listRefs(options, [`refs/heads/${baseName}-*`, `refs/remotes/*/${baseName}-*`])
    )
  )
  const foldedBaseName = foldGitRefNameCase(`/${baseName}`)
  let highest = lastTriedSuffix
  for (const refName of listings.join('\n').split(/\r?\n/)) {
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
