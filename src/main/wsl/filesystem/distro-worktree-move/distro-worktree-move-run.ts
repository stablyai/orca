/** Moves a project's worktrees out of a distro up to their finished checkouts, or none of them. */
import { randomUUID } from 'node:crypto'
import { errorMessage } from '#shared/errors/error-message'
import type {
  DistroWorktreeMoveCheck,
  MovedDistroWorktreeOutcome
} from '#shared/wsl-move/distro-worktree-move-types'
import type { WindowsGitRunner } from '../wsl-drive-project-windows-git'
import {
  isBranchMoved,
  moveBranchToTarget,
  putBranchBack,
  whatStayed
} from './distro-worktree-move-git'
import {
  listDistroWorktreeMoves,
  removeDistroWorktreeMove,
  writeDistroWorktreeMove,
  type DistroWorktreeMove,
  type MovingDistroWorktree
} from './distro-worktree-move-journal'

/** What the user confirmed. */
export type ConfirmedDistroWorktrees = Pick<
  DistroWorktreeMove,
  'profileId' | 'projectId' | 'distro' | 'worktrees' | 'stayed' | 'driveLinks' | 'lineEndings'
>

type MoveDeps = { userDataPath: string; git: WindowsGitRunner; onProgress?: () => void }

/** The worktree that stopped the move, and why. */
type Failure = { path: string; detail: string } | { path: string; check: DistroWorktreeMoveCheck }

export async function runDistroWorktreeMove(
  deps: MoveDeps & {
    check: (worktree: MovingDistroWorktree) => Promise<DistroWorktreeMoveCheck>
    now: () => Date
  },
  confirmed: ConfirmedDistroWorktrees
): Promise<MovedDistroWorktreeOutcome[]> {
  const move: DistroWorktreeMove = {
    ...confirmed,
    version: 1,
    migrationId: randomUUID(),
    phase: 'prepared',
    worktreeIds: [],
    rewrittenStores: [],
    createdAt: deps.now().toISOString()
  }
  writeDistroWorktreeMove(deps.userDataPath, move)
  for (const worktree of move.worktrees) {
    const path = worktree.oldPath
    const check = await deps.check(worktree)
    if (
      !check.canMove ||
      check.branch !== worktree.branch ||
      check.commit !== worktree.commit ||
      check.targetPath !== worktree.targetPath
    ) {
      return putBack(deps, move, { path, check })
    }
    try {
      await moveBranchToTarget(deps.git, { ...worktree, migrationId: move.migrationId })
    } catch (error) {
      return putBack(deps, move, { path, detail: errorMessage(error) })
    }
  }
  return checkedOut(deps, move)
}

/**
 * At a start, before the profile loads: a move that stopped halfway goes on if every branch is in
 * its new folder, else all go back. One that can't be read now, such as on a missing drive, stays
 * journaled for the next start.
 */
export async function settleDistroWorktreeMoves(deps: MoveDeps, profileId: string): Promise<void> {
  for (const move of listDistroWorktreeMoves(deps.userDataPath)) {
    if (move.profileId !== profileId || move.phase !== 'prepared') {
      continue
    }
    try {
      if (await areAllMoved(deps, move)) {
        checkedOut(deps, move)
      } else {
        await putBack(deps, move, null)
      }
    } catch (error) {
      console.warn('[distro-worktree-move] Could not settle a move yet:', errorMessage(error))
    }
  }
}

async function areAllMoved(deps: MoveDeps, move: DistroWorktreeMove): Promise<boolean> {
  for (const worktree of move.worktrees) {
    if (!(await isBranchMoved(deps.git, { ...worktree, migrationId: move.migrationId }))) {
      return false
    }
  }
  return true
}

/** Throws with the journal kept when Git can't say or do more now. */
async function putBack(
  deps: MoveDeps,
  move: DistroWorktreeMove,
  failure: Failure | null
): Promise<MovedDistroWorktreeOutcome[]> {
  const outcomes: MovedDistroWorktreeOutcome[] = []
  const left: MovingDistroWorktree[] = []
  for (const worktree of move.worktrees) {
    const path = worktree.oldPath
    const moving = { ...worktree, migrationId: move.migrationId }
    const undone = await putBranchBack(deps.git, moving, deps.onProgress)
    const stayed =
      undone === 'left'
        ? await whatStayed(deps.git, moving)
        : undone === 'kept-new-folder'
          ? { hasNewFolder: true, branchIsBack: true as const }
          : null
    if (stayed) {
      const { hasNewFolder, ...rest } = stayed
      left.push({ ...worktree, ...rest, ...(hasNewFolder && { hasNewFolder: true }) })
    }
    const failed = failure?.path === path ? failure : null
    if (failed && 'check' in failed && !stayed) {
      outcomes.push({ path, outcome: 'changed', check: failed.check })
      continue
    }
    const detail = failed && 'detail' in failed ? failed.detail : null
    const { branch, targetPath } = worktree
    outcomes.push(
      stayed
        ? { path, outcome: 'left', detail, branch, targetPath, ...stayed }
        : { path, outcome: 'put-back', detail }
    )
  }
  if (left.length > 0) {
    writeDistroWorktreeMove(deps.userDataPath, { ...move, phase: 'left', worktrees: left })
  } else {
    removeDistroWorktreeMove(deps.userDataPath, move.migrationId)
  }
  return outcomes
}

function checkedOut(deps: MoveDeps, move: DistroWorktreeMove): MovedDistroWorktreeOutcome[] {
  // What an earlier try left behind is moved now.
  for (const earlier of listDistroWorktreeMoves(deps.userDataPath)) {
    if (
      earlier.phase === 'left' &&
      earlier.profileId === move.profileId &&
      earlier.projectId === move.projectId
    ) {
      removeDistroWorktreeMove(deps.userDataPath, earlier.migrationId)
    }
  }
  writeDistroWorktreeMove(deps.userDataPath, { ...move, phase: 'checked-out' })
  return move.worktrees.map(({ oldPath }) => ({ path: oldPath, outcome: 'checked-out' }))
}
