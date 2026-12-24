import { isShowRefNoMatchError } from '../../../../shared/git/refs/git-show-ref-no-match'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { iterateProcessOutputLines } from '../../../../shared/process-observation/process-output-field-scanner'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { isFullGitObjectId } from '../../refs/resolution/commit-object-ref'
import {
  gitExecOptions,
  normalizeLocalBranchRef,
  type GitWorktreeExecOptions,
  type VerifiedMergedBranchHead
} from '../worktree-operation-options'

const ALWAYS_PROTECTED_BRANCH_NAMES = new Set(['main', 'master'])

/** Returns true when `verified` matches the exact live branch name and full commit OID. */
export function verifiedMergedBranchMatches(
  branchName: string,
  liveHead: string,
  verified: VerifiedMergedBranchHead | undefined
): boolean {
  if (!verified) {
    return false
  }
  const verifiedBranch = normalizeLocalBranchRef(verified.branchName).trim()
  const verifiedHead = verified.headOid.trim()
  return (
    verifiedBranch.length > 0 &&
    verifiedBranch === branchName &&
    isFullGitObjectId(verifiedHead) &&
    liveHead.toLowerCase() === verifiedHead.toLowerCase()
  )
}

/** Fail-closed guard protecting `main`, `master`, `init.defaultBranch`, HEAD, and any locally recorded remote HEAD branch. */
export async function isProtectedDefaultBranch(
  repoPath: string,
  branchName: string,
  options: GitWorktreeExecOptions
): Promise<boolean> {
  const normalized = normalizeLocalBranchRef(branchName).trim()
  if (!normalized) {
    return true
  }
  const lower = normalized.toLowerCase()
  if (ALWAYS_PROTECTED_BRANCH_NAMES.has(lower)) {
    return true
  }
  try {
    const exec = gitExecOptions(repoPath, { ...options, spawnOnWorkerThread: true })
    const [remoteHeads, initDefault, primary] = await Promise.all([
      gitExecFileAsync(
        ['for-each-ref', '--format=%(refname)%00%(symref)', 'refs/remotes/**/HEAD'],
        exec
      ),
      gitExecFileAsync(['config', '--get', '--default', '', 'init.defaultBranch'], exec),
      // A bare project has no checkout. Its HEAD can differ from the linked repo path's HEAD.
      gitExecFileAsync(['symbolic-ref', '--quiet', 'main-worktree/HEAD'], exec).catch(
        (error: unknown) => {
          if (isShowRefNoMatchError(error)) {
            return null
          }
          throw error
        }
      )
    ])
    if (primary?.stdout.trim().toLowerCase() === `refs/heads/${lower}`) {
      return true
    }
    const configured = initDefault.stdout.trim()
    if (configured && configured.toLowerCase() === lower) {
      return true
    }
    for (const line of iterateProcessOutputLines(remoteHeads.stdout)) {
      const sep = line.indexOf('\0')
      if (sep === -1) {
        continue
      }
      const ref = line.slice(0, sep)
      const symref = line.slice(sep + 1)
      const prefix = ref.replace(/HEAD$/, '')
      if (prefix && symref.startsWith(prefix)) {
        const remoteDefault = symref.slice(prefix.length)
        if (remoteDefault.toLowerCase() === lower) {
          return true
        }
      }
    }
    return false
  } catch (error) {
    console.warn('[git] Could not check default branches. Keeping the local branch.', error)
    return true
  }
}

export function protectedBranchResult(branchName: string): RemoveWorktreeResult {
  return {
    branchDeleted: false,
    branchDeleteOutcome: 'preserved',
    preservedBranch: { branchName, reason: 'protected' }
  }
}
