/** What a finished move tells the user after the restart, until they dismiss it. */
import type { DistroWorktreeMoveNotice } from '../../../../shared/wsl-move/distro-worktree-move-types'
import {
  isDistroWorktreeMoveSettled,
  listDistroWorktreeMoves,
  writeDistroWorktreeMove
} from './distro-worktree-move-journal'

export function listDistroWorktreeMoveNotices(
  userDataPath: string,
  owner: { profileId: string; projectId: string }
): DistroWorktreeMoveNotice[] {
  return listDistroWorktreeMoves(userDataPath)
    .filter(
      (move) =>
        move.profileId === owner.profileId &&
        move.projectId === owner.projectId &&
        isDistroWorktreeMoveSettled(move) &&
        !move.noticeDismissed
    )
    .map(({ migrationId, distro, worktrees }) => ({
      migrationId,
      distro,
      worktrees: worktrees.map(({ oldPath, targetPath, onlyInOldFolder }) => ({
        path: oldPath,
        targetPath,
        onlyInOldFolder
      }))
    }))
}

export function dismissDistroWorktreeMoveNotice(userDataPath: string, migrationId: string): void {
  const move = listDistroWorktreeMoves(userDataPath).find(
    (entry) => entry.migrationId === migrationId
  )
  if (move && isDistroWorktreeMoveSettled(move)) {
    writeDistroWorktreeMove(userDataPath, { ...move, noticeDismissed: true })
  }
}
