import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveGitPathValue } from '../../../../shared/git/metadata/git-metadata-path'
import { isSafeGitRefName } from '../../../../shared/git/status/git-status-upstream-ref'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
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
export async function defaultBranchProtection(
  repoPath: string,
  branchName: string,
  options: GitWorktreeExecOptions
): Promise<'protected' | 'unverified' | undefined> {
  const normalized = normalizeLocalBranchRef(branchName).trim()
  if (!normalized) {
    return 'unverified'
  }
  const lower = normalized.toLowerCase()
  if (ALWAYS_PROTECTED_BRANCH_NAMES.has(lower)) {
    return 'protected'
  }
  try {
    const exec = gitExecOptions(repoPath, { ...options, spawnOnWorkerThread: true })
    const readHead = async (ref: string) => {
      try {
        return (await gitExecFileAsync(['symbolic-ref', '--quiet', ref], exec)).stdout.trim()
      } catch (error) {
        if (!isShowRefNoMatchError(error)) {
          throw error
        }
        return null
      }
    }
    const [remoteHeads, remotes, initDefault, primary] = await Promise.all([
      gitExecFileAsync(
        ['for-each-ref', '--format=%(refname)%00%(symref)', 'refs/remotes/**/HEAD'],
        exec
      ),
      gitExecFileAsync(['remote'], exec),
      gitExecFileAsync(['config', '--get', '--default', '', 'init.defaultBranch'], exec),
      // A bare project has no checkout. Its HEAD can differ from the linked repo path's HEAD.
      readHead('main-worktree/HEAD')
    ])
    if (
      primary?.toLowerCase() === `refs/heads/${lower}` ||
      initDefault.stdout.trim().toLowerCase() === lower
    ) {
      return 'protected'
    }
    const missing = new Set(['origin', ...iterateProcessOutputLines(remotes.stdout)])
    for (const line of iterateProcessOutputLines(remoteHeads.stdout)) {
      const [ref, target] = line.split('\0')
      const prefix = ref.slice(0, -4)
      if (target?.startsWith(prefix)) {
        if (target.slice(prefix.length).toLowerCase() === lower) {
          return 'protected'
        }
        missing.delete(prefix.slice('refs/remotes/'.length, -1))
      }
    }
    // Most remotes have no HEAD. Only ask Git about possible loose refs or reftable entries.
    let root: string | null = null
    if (missing.size > 1) {
      const { stdout } = await gitExecFileAsync(
        ['rev-parse', '--git-path', 'refs/remotes', '--show-ref-format'],
        exec
      )
      const [path, format, extra] = stdout.trimEnd().split(/\r?\n/)
      if (!extra && (format === 'files' || format === '--show-ref-format')) {
        root = resolveGitPathValue(repoPath, path, options)
        // A guest Git path may be unreadable from the host. Fall back to symbolic-ref.
        if (root && !(await lstat(join(root, '..', '..', 'HEAD')).catch(() => null))) {
          root = null
        }
      }
    }
    // for-each-ref omits a symbolic HEAD whose tracking branch is missing.
    const defaults = await mapWithConcurrency([...missing], 4, async (name) => {
      const prefix = `refs/remotes/${name}/`
      const head = `${prefix}HEAD`
      if (!isSafeGitRefName(head)) {
        return false
      }
      if (root) {
        options.signal?.throwIfAborted()
        const file = await lstat(join(root, name, 'HEAD')).catch(
          (error) => error?.code !== 'ENOENT'
        )
        if (!file) {
          return false
        }
      }
      const ref = await readHead(head)
      return ref?.startsWith(prefix) && ref.slice(prefix.length).toLowerCase() === lower
    })
    return defaults.some(Boolean) ? 'protected' : undefined
  } catch (error) {
    console.warn('[git] Could not check default branches. Keeping the local branch.', error)
    return 'unverified'
  }
}

export function retainedDefaultBranch(
  branchName: string,
  reason: 'protected' | 'unverified',
  head?: string
): RemoveWorktreeResult {
  return {
    branchDeleted: false,
    branchDeleteOutcome: 'preserved',
    ...(reason === 'protected'
      ? { preservedBranch: { branchName, reason } }
      : head
        ? { preservedBranch: { branchName, reason, head } }
        : {})
  }
}
