/**
 * The Git half of a worktree moving out of a distro, all with Git for Windows on the repo's own
 * folder, so neither the move nor its recovery needs the distro. The old folder only lets go of its
 * branch: its files, index and commit stay. Every step can be the last before a crash.
 */
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep, win32 } from 'node:path'
import { hasErrorCode } from '../../../../shared/errors/errno-code'
import { readWorktreeLinks } from '../../../git/worktrees/removal/worktree-prune-guard'
import type { WindowsGitRunner } from '../wsl-drive-project-windows-git'
import { isThere } from './distro-worktree-move-check'
import type { MovingDistroWorktree } from './distro-worktree-move-journal'

type Move = Pick<MovingDistroWorktree, 'repoPath' | 'entry' | 'targetPath' | 'branch' | 'commit'>

// Git for Windows can't see the old folder, so without a lock its prune would drop the record.
const LOCK_REASON = 'Orca moved this worktree to a Windows folder; this one is kept.'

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
      ...(branch ? [] : ['--detach']),
      '--',
      targetPath,
      branch ? branch.slice('refs/heads/'.length) : commit
    ],
    repoPath
  )
  if (!(await isBranchMoved(git, move))) {
    throw new Error('distro_worktree_target_incomplete')
  }
}

/**
 * Undoes a move, finished or not. `put-back`: the old folder has its branch again. `left`: someone
 * changed a side since; nothing more was touched. Safe to repeat, and for a move that never began.
 */
export async function putBranchBack(
  git: WindowsGitRunner,
  move: Move
): Promise<'put-back' | 'left'> {
  const outcome = await undoBranchMove(git, move)
  await unlockOldRecord(move.entry)
  return outcome
}

async function undoBranchMove(git: WindowsGitRunner, move: Move): Promise<'put-back' | 'left'> {
  const { entry, repoPath, branch, commit, targetPath } = move
  const target = await targetRecord(move)
  if (target) {
    // Git writes the index last: without one, this checkout never finished.
    const isAsGitLeftIt =
      !(await isThere(join(target, 'index'))) || (await isBranchMoved(git, move))
    if (isAsGitLeftIt && (await holdsOnlyCommittedFiles(git, move))) {
      // Twice: Git keeps its own lock on it until the checkout is done.
      await git(['worktree', 'remove', '--force', '--force', '--', targetPath], repoPath)
    } else {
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
  }
  if (branch) {
    const old = await headOf(git, move, entry)
    if (old.ref !== branch) {
      const tip = (await git(['rev-parse', '--verify', branch], repoPath)).trim()
      if (old.ref || old.commit !== commit || tip !== commit) {
        return 'left'
      }
      await git([`--git-dir=${entry}`, 'symbolic-ref', 'HEAD', branch], repoPath)
    }
  }
  return 'put-back'
}

/** No file in the new folder has a name the commit doesn't have, so nobody put one there. */
async function holdsOnlyCommittedFiles(git: WindowsGitRunner, move: Move): Promise<boolean> {
  const { repoPath, commit, targetPath } = move
  const entries = await readdir(targetPath, { recursive: true, withFileTypes: true }).catch(
    (error: unknown) => {
      if (hasErrorCode(error, 'ENOENT')) {
        return []
      }
      throw error
    }
  )
  const listed = await git(['ls-tree', '-r', '-z', '--name-only', '--full-tree', commit], repoPath)
  const committed = new Set(['.git', ...listed.split('\0')])
  return entries.every(
    (entry) =>
      entry.isDirectory() ||
      committed.has(relative(targetPath, join(entry.parentPath, entry.name)).replaceAll(sep, '/'))
  )
}

/** The new folder has the branch at the commit and every file as committed. */
export async function isBranchMoved(git: WindowsGitRunner, move: Move): Promise<boolean> {
  const target = await targetRecord(move)
  if (!target || !(await isThere(join(target, 'index')))) {
    return false
  }
  const head = await headOf(git, move, target)
  return (
    head.ref === move.branch &&
    head.commit === move.commit &&
    (await git(['status', '--porcelain', '--untracked-files=no'], move.targetPath)).trim() === ''
  )
}

/** The new folder's record, once Git made one. */
async function targetRecord(move: Move): Promise<string | null> {
  const wanted = win32.resolve(move.targetPath, '.git').toLowerCase()
  const records = await readWorktreeLinks(dirname(move.entry))
  return records.find(({ link }) => win32.resolve(link).toLowerCase() === wanted)?.entry ?? null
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

async function unlockOldRecord(entry: string): Promise<void> {
  if (await isKeptOldRecord(entry)) {
    await rm(join(entry, 'locked'))
  }
}

/** The record of a folder whose worktree moved out before. */
export async function isKeptOldRecord(entry: string): Promise<boolean> {
  const file = join(entry, 'locked')
  return (await isThere(file)) && (await readFile(file, 'utf8')) === LOCK_REASON
}
