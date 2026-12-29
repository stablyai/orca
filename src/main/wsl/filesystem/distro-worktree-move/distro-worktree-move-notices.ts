/** What a move tells the user once it is over, until they dismiss it. */
import type { DistroWorktreeMoveNotice } from '#shared/wsl-move/distro-worktree-move-types'
import {
  isDistroWorktreeMoveSettled,
  listDistroWorktreeMoves,
  removeDistroWorktreeMove,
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
    .map(({ phase, migrationId, distro, worktrees, lineEndings, lineEndingsNotSetIn }) =>
      phase === 'left'
        ? {
            kind: 'not-given-back',
            migrationId,
            distro,
            worktrees: worktrees.map(
              ({ oldPath, targetPath, branch, hasNewFolder, branchIsBack }) => ({
                path: oldPath,
                targetPath,
                branch,
                hasNewFolder: hasNewFolder === true,
                ...(branchIsBack && { branchIsBack })
              })
            )
          }
        : {
            kind: 'moved',
            migrationId,
            distro,
            worktrees: worktrees.map(({ oldPath, targetPath, onlyInOldFolder }) => ({
              path: oldPath,
              targetPath,
              onlyInOldFolder
            })),
            ...(lineEndings === 'failed' && { lineEndingsNotSet: true, lineEndingsNotSetIn })
          }
    )
}

export function dismissDistroWorktreeMoveNotice(userDataPath: string, migrationId: string): void {
  const move = listDistroWorktreeMoves(userDataPath).find(
    (entry) => entry.migrationId === migrationId
  )
  if (move?.phase === 'left') {
    removeDistroWorktreeMove(userDataPath, migrationId)
  } else if (move && isDistroWorktreeMoveSettled(move)) {
    writeDistroWorktreeMove(userDataPath, { ...move, noticeDismissed: true })
  }
}
