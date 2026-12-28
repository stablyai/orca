/**
 * The Git half of a worktree moving out of a distro, all with Git for Windows on the repo's own
 * folder, so neither the move nor its recovery needs the distro. The old folder only lets go of its
 * branch: its files, index and commit stay. Every step can be the last before a crash.
 */
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, win32 } from 'node:path'
import { hasErrorCode } from '#shared/errors/errno-code'
import { isUnsupportedWorktreeAddLockReasonError } from '#shared/git/worktrees/git-worktree-command-capabilities'
import { readWorktreeLinks } from '../../../git/worktrees/removal/worktree-prune-guard'
import type { WindowsGitRunner } from '../wsl-drive-project-windows-git'
import { isThere } from './distro-worktree-move-check'
import type { DistroWorktreeMove, MovingDistroWorktree } from './distro-worktree-move-journal'
import {
  holdsOnlyCommittedFiles,
  readNewFolder,
  removeNewFolder
} from './distro-worktree-new-folder-content'

type Move = Pick<MovingDistroWorktree, 'repoPath' | 'entry' | 'targetPath' | 'branch' | 'commit'> &
  Pick<DistroWorktreeMove, 'migrationId'>

// Git for Windows can't see the old folder, so without a lock its prune would drop the record.
const LOCK_REASON = 'Orca moved this worktree to a Windows folder; this one is kept.'
// Git writes it before anything else in the record, so a checkout without it is somebody else's.
const targetLockReason = ({ migrationId }: Pick<Move, 'migrationId'>): string =>
  `Orca is moving a worktree to this folder (${migrationId}).`

/** Throws when Git refuses a step; `putBranchBack` then puts things back. */
export async function moveBranchToTarget(git: WindowsGitRunner, move: Move): Promise<void> {
  const { entry, repoPath, branch, commit, targetPath } = move
  await lockOldRecord(entry)
  const source = await headOf(git, move, entry)
  if (source.ref !== branch || source.commit !== commit) {
    throw new Error('distro_worktree_branch_changed')
  }
  if (branch) {
    // Refuses if HEAD moved off the commit since the check. Runs no hook and touches no file.
    await git(
      [
        `--git-dir=${entry}`,
        'update-ref',
        '--no-deref',
        '-m',
        'orca: branch moved to a Windows folder',
        'HEAD',
        commit,
        commit
      ],
      repoPath
    )
  }
  await git(
    [
      'worktree',
      'add',
      '--lock',
      '--reason',
      targetLockReason(move),
      ...(branch ? [] : ['--detach']),
      '--',
      targetPath,
      branch ? branch.slice('refs/heads/'.length) : commit
    ],
    repoPath
  ).catch((error: unknown) => {
    throw isUnsupportedWorktreeAddLockReasonError(error)
      ? new Error('distro_worktree_windows_git_too_old', { cause: error })
      : error
  })
  if (!(await isBranchMoved(git, move))) {
    throw new Error('distro_worktree_target_incomplete')
  }
}

export type BranchPutBack = 'put-back' | 'kept-new-folder' | 'left'

/**
 * Undoes a move, finished or not. `put-back`: the old folder has its branch again.
 * `kept-new-folder`: it has, but the new folder holds something of the user's and stays. `left`:
 * someone changed a side since; nothing more was touched. Safe to repeat, and for a move that never
 * began.
 */

export async function putBranchBack(
  git: WindowsGitRunner,
  move: Move,
  onProgress?: () => void
): Promise<BranchPutBack> {
  const outcome = await undoBranchMove(git, move, onProgress)
  await unlockTarget(move)
  if (await isKeptOldRecord(move.entry)) {
    await rm(join(move.entry, 'locked'))
  }
  return outcome
}

/**
 * After `left`: whether the user has something to sort out. Null when the old folder has a branch
 * they chose and no new folder is there.
 */
export async function whatStayed(
  git: WindowsGitRunner,
  move: Move
): Promise<{ hasNewFolder: boolean } | null> {
  const hasNewFolder = await isThere(move.targetPath)
  return hasNewFolder || (await headOf(git, move, move.entry)).ref === null
    ? { hasNewFolder }
    : null
}

/** The new folder is an ordinary worktree again. Safe to repeat. */
export async function unlockTarget(
  move: Pick<Move, 'entry' | 'targetPath' | 'migrationId'>
): Promise<void> {
  const target = await targetRecord(move)
  if (target) {
    await rm(join(target, 'locked'))
  }
}

async function undoBranchMove(
  git: WindowsGitRunner,
  move: Move,
  onProgress?: () => void
): Promise<BranchPutBack> {
  const { entry, repoPath, branch, commit, targetPath } = move
  const target = await targetRecord(move)
  let isKept = false
  if (target) {
    const isFinished = await isWholeCheckout(target, targetPath)
    // Before every check, so that what is saved during one counts as changed.
    const content = await readNewFolder(targetPath, onProgress)
    const changes = isFinished ? await changesSinceMove(git, move, target) : []
    const readFiles = !isFinished || changes?.length !== 0
    if (
      // Only files gone: a removal cut off halfway, which goes on here.
      changes?.every((change) => change.startsWith(' D ')) &&
      (await holdsOnlyCommittedFiles(git, move, content, { readFiles, onProgress })) &&
      // Not `git worktree remove`: it refuses a folder whose `.git` is gone, as its own kill leaves it.
      (await removeNewFolder(targetPath, content, onProgress))
    ) {
      await removeRecord(target)
    } else if (await isThere(join(target, 'HEAD'))) {
      const head = await headOf(git, move, target)
      if (head.commit !== commit) {
        return 'left'
      }
      if (branch && head.ref === branch) {
        // Someone has files of their own there; they stay, only the branch goes back.
        await git(
          [`--git-dir=${target}`, 'update-ref', '--no-deref', 'HEAD', commit, commit],
          repoPath
        )
      }
    }
    isKept = await isThere(targetPath)
  }
  if (branch) {
    const old = await headOf(git, move, entry)
    if (old.ref !== branch) {
      const tip = (await git(['rev-parse', '--verify', branch], repoPath)).trim()
      const holder = await git(['for-each-ref', '--format=%(worktreepath)', branch], repoPath)
      if (old.ref || old.commit !== commit || tip !== commit || holder.trim()) {
        return 'left'
      }
      await git([`--git-dir=${entry}`, 'symbolic-ref', 'HEAD', branch], repoPath)
    }
  }
  return isKept ? 'kept-new-folder' : 'put-back'
}

/** The new folder has the branch at the commit and every file as committed. */
export async function isBranchMoved(git: WindowsGitRunner, move: Move): Promise<boolean> {
  const target = await targetRecord(move)
  return (
    target !== null &&
    (await isWholeCheckout(target, move.targetPath)) &&
    (await changesSinceMove(git, move, target))?.length === 0
  )
}

/** Git's status rows of tracked files; null once the new folder is on another branch or commit. */
async function changesSinceMove(
  git: WindowsGitRunner,
  move: Move,
  target: string
): Promise<string[] | null> {
  const head = await headOf(git, move, target)
  if (head.ref !== move.branch || head.commit !== move.commit) {
    return null
  }
  const status = await git(['status', '--porcelain', '--untracked-files=no'], move.targetPath)
  return status.split('\n').filter((row) => row.trim())
}

/** Git writes the index last, and a removal can take the folder's `.git` first. */
const isWholeCheckout = async (record: string, folder: string): Promise<boolean> =>
  (await isThere(join(record, 'index'))) && (await isThere(join(folder, '.git')))

/** What names it as this move's goes last, so the next start can go on with a half-removed one. */
async function removeRecord(record: string): Promise<void> {
  const names = await readdir(record)
  for (const name of names.filter((each) => each !== 'gitdir' && each !== 'locked')) {
    await rm(join(record, name), { recursive: true, maxRetries: 3 })
  }
  // Before `locked`: Git refuses the path again while a record without a lock still names it.
  await rm(join(record, 'gitdir'), { force: true, maxRetries: 3 })
  await rm(record, { recursive: true, maxRetries: 3 })
}

/** The new folder's record, once this move made one; never another checkout at the same path. */
async function targetRecord(
  move: Pick<Move, 'entry' | 'targetPath' | 'migrationId'>
): Promise<string | null> {
  const wanted = win32.resolve(move.targetPath, '.git').toLowerCase()
  const records = await readWorktreeLinks(dirname(move.entry))
  const entry = records.find(({ link }) => win32.resolve(link).toLowerCase() === wanted)?.entry
  return entry && (await lockOf(entry)) === targetLockReason(move) ? entry : null
}

async function headOf(
  git: WindowsGitRunner,
  move: Move,
  record: string
): Promise<{ ref: string | null; commit: string }> {
  const read = async (args: string[]): Promise<string> =>
    (await git([`--git-dir=${record}`, 'rev-parse', ...args], move.repoPath)).trim()
  const ref = await read(['--symbolic-full-name', 'HEAD'])
  return { ref: ref === 'HEAD' ? null : ref, commit: await read(['--verify', 'HEAD']) }
}

/** A lock the user set stays theirs. */
async function lockOldRecord(entry: string): Promise<void> {
  await writeFile(join(entry, 'locked'), LOCK_REASON, { flag: 'wx' }).catch((error: unknown) => {
    if (!hasErrorCode(error, 'EEXIST')) {
      throw error
    }
  })
}

/** The record of a folder whose worktree moved out before. */
export async function isKeptOldRecord(entry: string): Promise<boolean> {
  return (await lockOf(entry)) === LOCK_REASON
}

async function lockOf(entry: string): Promise<string | null> {
  const file = join(entry, 'locked')
  return (await isThere(file)) ? (await readFile(file, 'utf8')).trim() : null
}
