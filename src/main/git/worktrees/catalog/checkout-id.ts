import { stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { readWorktreeAdminDirectories, hostPathKey } from '#shared/git/worktrees/git-worktree-admin'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import { throwIfWslStopTripped } from '../../../wsl/filesystem/wsl-stop-tripwire-scope'
import type { GitWorktreeExecOptions } from '../worktree-operation-options'
import { withDeadline } from './created-worktree-disk-probe'
import { buildWorktreeAdminOptions } from './worktree-admin-options'

/** A catalog read lists twice within 5 s; ids that take longer are left out rather than cost it rows. */
const LIST_DEADLINE_MS = 500
const CHECK_DEADLINE_MS = 3_000
let turns: Promise<unknown> = Promise.resolve()
let stuck = false

/**
 * One read at a time, so a share that hangs holds one of the app's four file workers, never more. A read
 * that takes over 0.5 s, whoever still waits for it, frees the queue; no other starts until it settles.
 */
function inTurn(read: () => Promise<void>): Promise<void> {
  const started = turns.then(() => {
    if (stuck) {
      throw new Error('an earlier id read has not settled')
    }
    let settled = false
    const work = read().finally(() => {
      settled = true
      stuck = false
    })
    const over = withDeadline(work, LIST_DEADLINE_MS).catch(() => {
      stuck = !settled
    })
    return { work, over }
  })
  turns = started.then(
    ({ over }) => over,
    () => {}
  )
  return started.then(({ work }) => work)
}

/**
 * Git writes `commondir` once, when it adds the worktree: its time is new for a re-added one and kept by
 * a move or repair. Only the repository's own records are read, so a worktree on a dead share is no matter.
 */
async function checkoutIdReader(
  repoPath: string,
  options: GitWorktreeExecOptions,
  deadlineMs: number,
  only?: string
): Promise<(worktreePath: string) => string | undefined> {
  const ids = new Map<string, string>()
  let over = false
  const beforeTouch = (): void => {
    throwIfWslStopTripped()
    if (over) {
      throw new Error('deadline exceeded')
    }
  }
  const read = async (): Promise<void> => {
    beforeTouch()
    // Without the signal: an abort must not end this turn while its read still holds the worker.
    const { signal: _, ...unaborted } = options
    const { adminOptions } = buildWorktreeAdminOptions(repoPath, unaborted)
    const records = await readWorktreeAdminDirectories(
      repoPath,
      { ...adminOptions, beforeTouch },
      false,
      1
    )
    // Hand-edited records can name one path twice; any change to either is another id.
    const recordsByPath = new Map<string, string[]>()
    for (const { gitDir, worktreePath } of records) {
      const key = worktreePath && hostPathKey(worktreePath)
      if (key && (!only || key === hostPathKey(only))) {
        recordsByPath.set(key, [...(recordsByPath.get(key) ?? []), gitDir])
      }
    }
    for (const [key, gitDirs] of recordsByPath) {
      const written: string[] = []
      for (const gitDir of gitDirs) {
        beforeTouch()
        const file = await stat(join(gitDir, 'commondir'), { bigint: true }).catch(() => null)
        if (file) {
          written.push(`${basename(gitDir)}@${file.mtimeNs}`)
        }
      }
      // Half an id would read as another worktree.
      if (written.length === gitDirs.length) {
        ids.set(key, written.sort().join('+'))
      }
    }
  }
  if (!stuck) {
    await withDeadline(inTurn(read), deadlineMs, options.signal).catch(() => {})
    over = true
  }
  throwIfWslStopTripped()
  return (worktreePath) => ids.get(hostPathKey(worktreePath))
}

export async function withCheckoutIds(
  repoPath: string,
  worktrees: GitWorktreeInfo[],
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  if (worktrees.every((worktree) => worktree.isMainWorktree)) {
    return worktrees
  }
  const idOf = await checkoutIdReader(repoPath, options, LIST_DEADLINE_MS)
  return worktrees.map((worktree) => {
    const checkoutId = idOf(worktree.path)
    return checkoutId ? { ...worktree, checkoutId } : worktree
  })
}

export async function readCheckoutId(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions = {}
): Promise<string | undefined> {
  return (await checkoutIdReader(repoPath, options, CHECK_DEADLINE_MS, worktreePath))(worktreePath)
}
