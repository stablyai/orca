import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { readOperationInProgress } from '../../source-control/mutations/git-conflict-operation'
import { gitExecOptions, type GitWorktreeExecOptions } from '../worktree-operation-options'
import { isAddedJjWorkspace } from './jj-command'

// jj's own trunk() names: a workspace sitting on trunk has no branch of its own.
const TRUNK_REFS = new Set(['refs/heads/main', 'refs/heads/master', 'refs/heads/trunk'])

/**
 * jj detaches HEAD on every commit. When exactly one free bookmark sits at that commit, point HEAD
 * back at it so push, PR lookup and the sidebar see the branch. Returns the ref HEAD now names.
 */
export async function attachHeadToJjBookmark(
  worktreePath: string,
  head: string,
  options: GitWorktreeExecOptions = {}
): Promise<string | null> {
  if (!(await isAddedJjWorkspace(worktreePath, options))) {
    return null
  }
  try {
    const { current, free } = await readBookmarksAt(worktreePath, head, options)
    if (current) {
      return current
    }
    if (free.length !== 1 || (await readOperationInProgress(worktreePath, options)) !== null) {
      return null
    }
    const [ref] = free
    try {
      // Compare-and-swap: Git refuses if jj moved HEAD since it was read.
      await gitExecFileAsync(['update-ref', '--no-deref', '--stdin'], {
        ...gitExecOptions(worktreePath, options),
        stdin: `symref-update HEAD ${ref} oid ${head}\n`
      })
      return ref
    } catch (error) {
      options.signal?.throwIfAborted()
      // A concurrent status or listing read may have attached it first.
      const attached = (await readBookmarksAt(worktreePath, head, options)).current
      if (attached || String(error).includes('cannot lock ref')) {
        return attached
      }
      throw error
    }
  } catch (error) {
    options.signal?.throwIfAborted()
    console.warn(`[jj] could not attach HEAD to a bookmark in ${worktreePath}`, error)
    return null
  }
}

async function readBookmarksAt(
  worktreePath: string,
  head: string,
  options: GitWorktreeExecOptions
): Promise<{ current: string | null; free: string[] }> {
  const { stdout } = await gitExecFileAsync(
    [
      'for-each-ref',
      `--points-at=${head}`,
      '--format=%(refname)%00%(HEAD)%00%(worktreepath)',
      'refs/heads/'
    ],
    gitExecOptions(worktreePath, options)
  )
  const rows = stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\0'))
  return {
    current: rows.find(([, isHead]) => isHead === '*')?.[0] ?? null,
    free: rows
      .filter(([ref, , checkedOutAt]) => !checkedOutAt && !TRUNK_REFS.has(ref))
      .map(([ref]) => ref)
  }
}

export async function attachJjBookmarksInListing(
  worktrees: GitWorktreeInfo[],
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  const rows: GitWorktreeInfo[] = []
  // Sequential: rows sharing a commit must see which bookmark the previous row took.
  for (const row of worktrees) {
    const detached =
      !row.branch && row.head && !row.isBare && !row.isMainWorktree && !row.prunable && !row.locked
    const ref = detached ? await attachHeadToJjBookmark(row.path, row.head, options) : null
    rows.push(ref ? { ...row, branch: ref } : row)
  }
  return rows
}
