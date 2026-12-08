import { readDefaultBaseRefViaExec } from '../../../../shared/git/refs/git-default-base-ref'
import { iterateProcessOutputLines } from '../../../../shared/process-observation/process-output-field-scanner'
import { isFullGitObjectId } from '../../refs/resolution/commit-object-ref'
import {
  normalizeLocalBranchRef,
  type VerifiedMergedBranchHead
} from '../worktree-operation-options'

const ALWAYS_PROTECTED_BRANCH_NAMES = new Set(['main', 'master'])

type GitExec = (args: string[], cwd: string) => Promise<{ stdout: string; stderr: string }>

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

/** Fail-closed guard protecting `main`, `master`, the repo default branch, and any remote HEAD branch. */
export async function isProtectedDefaultBranch(
  repoPath: string,
  branchName: string,
  runGit: GitExec
): Promise<boolean> {
  const normalized = normalizeLocalBranchRef(branchName).trim()
  if (!normalized) {
    return true
  }
  const lower = normalized.toLowerCase()
  if (ALWAYS_PROTECTED_BRANCH_NAMES.has(lower)) {
    return true
  }
  const exec = (argv: string[]) => runGit(argv, repoPath)
  try {
    const [defaultBaseRef, remoteHeads] = await Promise.all([
      readDefaultBaseRefViaExec(exec),
      exec(['for-each-ref', '--format=%(refname)%00%(symref)', 'refs/remotes/*/HEAD'])
    ])
    if (defaultBaseRef) {
      const defaultBranch = defaultBaseRef.replace(/^(?:origin\/|refs\/heads\/)/, '')
      if (defaultBranch.toLowerCase() === lower) {
        return true
      }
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
    if (!defaultBaseRef) {
      const initDefault = await exec(['config', '--get', 'init.defaultBranch']).catch(() => null)
      const configured = initDefault?.stdout.trim()
      if (configured && configured.toLowerCase() === lower) {
        return true
      }
    }
    return false
  } catch {
    // Fail closed if Git cannot answer which branch is the repo default.
    return true
  }
}
