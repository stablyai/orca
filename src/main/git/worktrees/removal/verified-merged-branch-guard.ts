import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { resolveGitPathValue } from '../../../../shared/git/metadata/git-metadata-path'
import { isSafeGitRefName } from '../../../../shared/git/status/git-status-upstream-ref'
import { isShowRefNoMatchError } from '../../../../shared/git/refs/git-show-ref-no-match'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { openDirectory } from '../../../../shared/open-directory'
import { iterateProcessOutputLines } from '../../../../shared/process-observation/process-output-field-scanner'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { isFullGitObjectId } from '../../refs/resolution/commit-object-ref'
import {
  gitExecOptions,
  normalizeLocalBranchRef,
  type GitExecOptionsForWorktree,
  type GitWorktreeExecOptions,
  type VerifiedMergedBranchHead
} from '../worktree-operation-options'

const MAX_SYMBOLIC_REF_PROBES = 4
const REMOTE_ROWS_PER_SLICE = 1024
const MAX_LOOSE_ENTRIES = 128
const MAX_HEAD_ARGUMENT_BYTES = 8192

// Callers pass a short name, which can itself begin with refs/heads/.
export function isAlwaysProtectedBranch(branchName: string): boolean {
  const lower = branchName.toLowerCase()
  return lower === 'main' || lower === 'master'
}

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

async function remoteHeadDirectory(exec: GitExecOptionsForWorktree): Promise<string | null> {
  const { stdout } = await gitExecFileAsync(
    ['rev-parse', '--git-path', 'refs/remotes', '--show-ref-format'],
    exec
  )
  const [path, format, extra] = stdout.trimEnd().split(/\r?\n/)
  if (extra || (format !== 'files' && format !== '--show-ref-format')) {
    return null
  }
  const root = resolveGitPathValue(exec.cwd, path, exec)
  // A guest Git path may be unreadable from the host. Fall back to symbolic-ref.
  return root && (await lstat(join(root, '..', '..', 'HEAD')).catch(() => null)) ? root : null
}

// The files backend keeps every symbolic ref loose, even after packing the tracked branches.
async function looseRemoteHeads(root: string, signal?: AbortSignal): Promise<Set<string> | null> {
  const dirs = ['']
  const names = new Set(['origin'])
  let remaining = MAX_LOOSE_ENTRIES
  for (const prefix of dirs) {
    signal?.throwIfAborted()
    const entries = await openDirectory(join(root, prefix)).catch((error) => {
      if (!prefix && error?.code === 'ENOENT') {
        return []
      }
      throw error
    })
    for await (const entry of entries) {
      // Leave case folding and filesystem Unicode normalization to Git.
      if (
        --remaining < 0 ||
        entry.isSymbolicLink() ||
        (entry.name.toLowerCase() === 'head' && entry.name !== 'HEAD') ||
        (entry.isDirectory() && /[^\p{ASCII}]/u.test(entry.name))
      ) {
        return null
      }
      if (entry.isDirectory()) {
        dirs.push(prefix ? `${prefix}/${entry.name}` : entry.name)
      } else if (prefix && entry.name === 'HEAD') {
        if (!isSafeGitRefName(`refs/remotes/${prefix}/HEAD`)) {
          return null
        }
        names.add(prefix)
      }
    }
  }
  return names
}

async function configuredRemotes(exec: GitExecOptionsForWorktree): Promise<Set<string>> {
  const remotes = await gitExecFileAsync(['remote'], exec)
  const names = new Set(['origin'])
  let rows = 0
  for (const name of iterateProcessOutputLines(remotes.stdout)) {
    rows += 1
    if (rows % REMOTE_ROWS_PER_SLICE === 0) {
      await yieldToEventLoop(undefined, { signal: exec.signal })
    }
    if (isSafeGitRefName(`refs/remotes/${name}/HEAD`)) {
      names.add(name)
    }
  }
  return names
}

async function possibleRemoteHeads(
  exec: GitExecOptionsForWorktree,
  lower: string
): Promise<'protected' | Set<string>> {
  // On Windows openDirectory materializes the entire directory. Keep broad scans in Git.
  const root = process.platform === 'win32' ? undefined : await remoteHeadDirectory(exec)
  const loose = root ? await looseRemoteHeads(root, exec.signal).catch(() => null) : null
  if (loose && loose.size <= MAX_SYMBOLIC_REF_PROBES) {
    return loose
  }
  const names = loose ?? (await configuredRemotes(exec))
  const refs = loose ? Array.from(loose, (name) => `refs/remotes/${name}/HEAD`) : []
  const { stdout } = await gitExecFileAsync(
    [
      'for-each-ref',
      '--format=%(refname)%00%(symref)',
      ...(refs.length && refs.join(' ').length <= MAX_HEAD_ARGUMENT_BYTES
        ? refs
        : ['refs/remotes/**/HEAD'])
    ],
    exec
  )
  let rows = 0
  for (const line of iterateProcessOutputLines(stdout)) {
    rows += 1
    if (rows % REMOTE_ROWS_PER_SLICE === 0) {
      await yieldToEventLoop(undefined, { signal: exec.signal })
    }
    const [ref, target] = line.split('\0')
    if (!ref.endsWith('/HEAD')) {
      continue
    }
    const prefix = ref.slice(0, -4)
    if (target?.toLowerCase() === prefix.toLowerCase() + lower) {
      return 'protected'
    }
    names.delete(prefix.slice('refs/remotes/'.length, -1))
  }
  // for-each-ref omits dangling symbolic HEADs. Only files can rule out absent loose refs.
  if (loose || names.size <= MAX_SYMBOLIC_REF_PROBES) {
    return names
  }
  const directory = root === undefined ? await remoteHeadDirectory(exec) : root
  if (directory) {
    // Recheck origin even if it was absent or changed during a long loose-file scan.
    names.add('origin')
    const candidates = names.values()
    let probes = 1
    const checkFiles = async () => {
      for (const name of candidates) {
        if (probes > MAX_SYMBOLIC_REF_PROBES) {
          return
        }
        if (name === 'origin') {
          continue
        }
        exec.signal?.throwIfAborted()
        const file = await lstat(join(directory, name, 'HEAD')).catch(
          (error) => error?.code !== 'ENOENT'
        )
        if (file) {
          probes += 1
        } else {
          names.delete(name)
        }
      }
    }
    await Promise.all(Array.from({ length: MAX_SYMBOLIC_REF_PROBES }, checkFiles))
  }
  return names
}

/** Fail-closed guard protecting `main`, `master`, `init.defaultBranch`, HEAD, and locally recorded remote defaults. */
export async function defaultBranchProtection(
  repoPath: string,
  branchName: string,
  options: GitWorktreeExecOptions
): Promise<'protected' | 'unverified' | undefined> {
  if (!branchName) {
    return 'unverified'
  }
  const lower = branchName.toLowerCase()
  if (isAlwaysProtectedBranch(branchName)) {
    return 'protected'
  }
  try {
    const exec = gitExecOptions(repoPath, { ...options, spawnOnWorkerThread: true })
    const readHead = async (ref: string) => {
      try {
        const { stdout } = await gitExecFileAsync(['symbolic-ref', '--quiet', ref], exec)
        return stdout.replace(/\r?\n$/, '')
      } catch (error) {
        if (!isShowRefNoMatchError(error)) {
          throw error
        }
        return null
      }
    }
    const missing = await possibleRemoteHeads(exec, lower)
    if (missing === 'protected') {
      return missing
    }
    const [initDefault, primary] = await Promise.all([
      gitExecFileAsync(['config', '--get', '--default', '', 'init.defaultBranch'], exec),
      // A bare project has no checkout. Its HEAD can differ from the linked repo path's HEAD.
      readHead('main-worktree/HEAD')
    ])
    if (
      primary?.toLowerCase() === `refs/heads/${lower}` ||
      initDefault.stdout.replace(/\r?\n$/, '').toLowerCase() === lower
    ) {
      return 'protected'
    }
    // Keep the branch when verification would require spawning one child per fork.
    if (missing.size > MAX_SYMBOLIC_REF_PROBES) {
      return 'unverified'
    }
    const defaults = await Promise.all(
      [...missing].map(async (name) => {
        const prefix = `refs/remotes/${name}/`
        const ref = await readHead(`${prefix}HEAD`)
        return ref?.toLowerCase() === prefix.toLowerCase() + lower
      })
    )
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
    preservedBranch: { branchName, reason, ...(reason === 'unverified' && head ? { head } : {}) }
  }
}
