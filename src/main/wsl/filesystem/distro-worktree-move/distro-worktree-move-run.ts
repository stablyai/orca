/** Moves one worktree out of a distro up to its finished checkout, journaled before Git changes. */
import { randomUUID } from 'node:crypto'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { DistroWorktreeMoveCheck } from '../../../../shared/wsl-move/distro-worktree-move-types'
import type { WindowsGitRunner } from '../wsl-drive-project-windows-git'
import { moveBranchToTarget, recoverBranchMove } from './distro-worktree-move-git'
import {
  listDistroWorktreeMoves,
  removeDistroWorktreeMove,
  writeDistroWorktreeMove,
  type DistroWorktreeMove
} from './distro-worktree-move-journal'

/** What the user confirmed. */
export type ConfirmedDistroWorktree = Omit<
  DistroWorktreeMove,
  'version' | 'migrationId' | 'phase' | 'createdAt'
>

export type DistroWorktreeMoveOutcome =
  /** The new folder is complete; saved state still names the old one. */
  | { outcome: 'checked-out'; migrationId: string }
  /** The worktree is no longer as confirmed, or can't move any more; nothing changed. */
  | { outcome: 'changed'; check: DistroWorktreeMoveCheck }
  /** Git refused, and the old folder has its branch again. */
  | { outcome: 'put-back'; detail: string }
  /** Someone changed a folder meanwhile, so Orca left both as they are. */
  | { outcome: 'left'; detail: string }

type MoveDeps = { userDataPath: string; git: WindowsGitRunner }

export async function runDistroWorktreeMove(
  deps: MoveDeps & { check: () => Promise<DistroWorktreeMoveCheck>; now: () => Date },
  confirmed: ConfirmedDistroWorktree
): Promise<DistroWorktreeMoveOutcome> {
  const check = await deps.check()
  if (
    !check.canMove ||
    check.branch !== confirmed.branch ||
    check.commit !== confirmed.commit ||
    check.targetPath !== confirmed.targetPath
  ) {
    return { outcome: 'changed', check }
  }
  const move: DistroWorktreeMove = {
    ...confirmed,
    version: 1,
    migrationId: randomUUID(),
    phase: 'prepared',
    createdAt: deps.now().toISOString()
  }
  writeDistroWorktreeMove(deps.userDataPath, move)
  try {
    await moveBranchToTarget(deps.git, move)
  } catch (error) {
    return settle(deps, move, errorMessage(error))
  }
  return checkedOut(deps, move)
}

/**
 * At a start, before the profile loads: a move that stopped halfway finishes or goes back. One that
 * can't be read now, such as on a missing drive, stays journaled for the next start.
 */
export async function settleDistroWorktreeMoves(
  deps: MoveDeps,
  profileId: string
): Promise<DistroWorktreeMoveOutcome[]> {
  const outcomes: DistroWorktreeMoveOutcome[] = []
  for (const move of listDistroWorktreeMoves(deps.userDataPath)) {
    if (move.profileId !== profileId || move.phase !== 'prepared') {
      continue
    }
    try {
      outcomes.push(await settle(deps, move, 'interrupted'))
    } catch (error) {
      console.warn('[distro-worktree-move] Could not settle a move yet:', errorMessage(error))
    }
  }
  return outcomes
}

/** Throws with the journal kept when Git can't say or do more now. */
async function settle(
  deps: MoveDeps,
  move: DistroWorktreeMove,
  detail: string
): Promise<DistroWorktreeMoveOutcome> {
  const outcome = await recoverBranchMove(deps.git, move)
  if (outcome === 'finished') {
    return checkedOut(deps, move)
  }
  removeDistroWorktreeMove(deps.userDataPath, move.migrationId)
  return { outcome, detail }
}

function checkedOut(deps: MoveDeps, move: DistroWorktreeMove): DistroWorktreeMoveOutcome {
  writeDistroWorktreeMove(deps.userDataPath, { ...move, phase: 'checked-out' })
  return { outcome: 'checked-out', migrationId: move.migrationId }
}
