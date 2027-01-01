import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isFileMissing } from '#shared/errors/errno-code'
import { resolveWorktreeHostPath } from '#shared/git/metadata/git-metadata-path'
import { DIRTY_WORKTREE_REMOVAL_DETAIL } from '#shared/worktree/removal/removal'
import { lstat, readdirWithFileTypes } from '../../../filesystem/asar-transparent-fs'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import {
  WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS,
  gitExecOptions,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'
import { isHiddenTrackedFile } from './hidden-tracked-edits'
import { REMOVAL_STAT_ARGS, WorktreeStatusRefusal } from './worktree-removal-preflight'

async function pathChangedSince(
  path: string,
  since: number,
  signal: AbortSignal | undefined
): Promise<boolean> {
  let stats: Awaited<ReturnType<typeof lstat>>
  try {
    stats = await lstat(path)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
  if (stats.isDirectory()) {
    return leftoverChangedSince(path, since, signal)
  }
  // ctime also catches a file moved in with its old mtime, but deleting another hard link bumps it too.
  return stats.mtimeMs > since || (stats.nlink === 1 && stats.ctimeMs > since)
}

/** Refuses when a modified or untracked file changed after `since`. Files a partial deletion took do not count. */
export async function assertCheckoutUneditedSince(
  worktreePath: string,
  since: number,
  options: GitWorktreeExecOptions
): Promise<void> {
  const hostPath = resolveWorktreeHostPath(worktreePath, options) ?? worktreePath
  try {
    await lstat(join(hostPath, '.git'))
  } catch (error) {
    // Git would read an enclosing repository instead. Removal keeps the files of such a folder.
    if (isDefinitiveAbsence(error)) {
      return
    }
    throw error
  }
  const paths: string[] = []
  const collect = async (args: string[], pathOf: (entry: string) => string | undefined) => {
    let carry = ''
    const { stoppedEarly } = await gitStreamStdout(args, {
      ...gitExecOptions(worktreePath, options),
      timeoutMs: options.timeout ?? WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS,
      maxBuffer: Number.MAX_SAFE_INTEGER,
      onStdout: (chunk) => {
        const entries = (carry + chunk).split('\0')
        carry = entries.pop() ?? ''
        for (const entry of entries) {
          const path = pathOf(entry)
          if (path === undefined) {
            continue
          }
          // A truncated or undecodable name cannot establish that its file is absent.
          if (!path || path.includes('\uFFFD')) {
            return true
          }
          paths.push(path)
        }
        return false
      }
    })
    if (stoppedEarly || carry) {
      throw new WorktreeStatusRefusal(DIRTY_WORKTREE_REMOVAL_DETAIL)
    }
  }
  await collect(
    [
      ...REMOVAL_STAT_ARGS,
      'status',
      '--porcelain',
      '-z',
      '--no-renames',
      '--untracked-files=all',
      '--ignore-submodules=none'
    ],
    (entry) => (entry.startsWith(' D ') ? undefined : entry.slice(3))
  )
  // Status omits assume-unchanged and skip-worktree edits. Missing sparse paths are harmless.
  await collect(['ls-files', '-v', '--stage', '-z'], (entry) =>
    isHiddenTrackedFile(entry) ? entry.slice(entry.indexOf('\t') + 1) : undefined
  )
  for (const path of paths) {
    options.signal?.throwIfAborted()
    if (await pathChangedSince(join(hostPath, path), since, options.signal)) {
      throw new WorktreeStatusRefusal(DIRTY_WORKTREE_REMOVAL_DETAIL)
    }
  }
}

/** For folders Git does not look inside: unregistered leftovers and nested repositories. Ignored files count too. */
export async function leftoverChangedSince(
  root: string,
  since: number,
  signal: AbortSignal | undefined
): Promise<boolean> {
  const folders = [root]
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    const entries = await readdirWithFileTypes(folder).catch((error: unknown) => {
      // Partial cleanup can remove an empty folder after we list its parent.
      if (isFileMissing(error)) {
        return []
      }
      throw error
    })
    for (const entry of entries) {
      signal?.throwIfAborted()
      const path = join(folder, entry.name)
      if (entry.isDirectory()) {
        folders.push(path)
      } else if (await pathChangedSince(path, since, signal)) {
        return true
      }
    }
  }
  return false
}
