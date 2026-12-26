/** The window's own stores of a worktree that moved: it copies them once it opens and records each. */
import type { WslDriveUncPendingRendererRewrite } from '../../../../shared/wsl-move/wsl-drive-unc-renderer-store-keys'
import {
  WSL_MOVE_RENDERER_REWRITE_STORE_IDS,
  type WslMoveRecordStoreRewrittenResult
} from '../../../../shared/wsl-move/wsl-move-renderer-rewrite-types'
import { WSL_DRIVE_UNC_MAIN_STORE_IDS } from '../wsl-drive-unc-conversion-stores'
import { movedFoldersOf } from './distro-worktree-move-rekey'
import {
  listDistroWorktreeMoves,
  removeDistroWorktreeMove,
  writeDistroWorktreeMove,
  type DistroWorktreeMove
} from './distro-worktree-move-journal'

export const isDistroWorktreeMoveComplete = (move: DistroWorktreeMove): boolean =>
  move.phase === 'profile-rewritten' &&
  [...WSL_DRIVE_UNC_MAIN_STORE_IDS, ...WSL_MOVE_RENDERER_REWRITE_STORE_IDS].every((id) =>
    move.rewrittenStores.includes(id)
  )

export function listPendingDistroWorktreeWindowStores(
  userDataPath: string
): WslDriveUncPendingRendererRewrite[] {
  return listDistroWorktreeMoves(userDataPath)
    .filter(({ phase }) => phase === 'profile-rewritten')
    .map((move) => ({
      migrationId: move.migrationId,
      distro: move.distro,
      worktreeIds: move.worktreeIds,
      rootPaths: [],
      movedFolders: movedFoldersOf(move, move.stayed),
      storeIds: WSL_MOVE_RENDERER_REWRITE_STORE_IDS.filter(
        (id) => !move.rewrittenStores.includes(id)
      )
    }))
}

export function recordDistroWorktreeWindowStore(
  userDataPath: string,
  request: { migrationId: string; storeId: string }
): WslMoveRecordStoreRewrittenResult {
  const move = listDistroWorktreeMoves(userDataPath).find(
    ({ migrationId }) => migrationId === request.migrationId
  )
  if (!WSL_MOVE_RENDERER_REWRITE_STORE_IDS.some((id) => id === request.storeId)) {
    return { recorded: false, reason: 'unknown-store' }
  }
  if (move?.phase !== 'profile-rewritten' || move.rewrittenStores.includes(request.storeId)) {
    return { recorded: false, reason: 'not-pending' }
  }
  const next = { ...move, rewrittenStores: [...move.rewrittenStores, request.storeId] }
  if (isDistroWorktreeMoveComplete(next)) {
    removeDistroWorktreeMove(userDataPath, next.migrationId)
  } else {
    writeDistroWorktreeMove(userDataPath, next)
  }
  return { recorded: true }
}
