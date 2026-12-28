import { lockWslMoveWindowsForCommit } from '../quiescence/wsl-move-window-write-hold'
import { WslMoveStop } from './wsl-move-driver-exit-recheck'
import type { WslMovePrepared } from './wsl-move-driver-plan'
import { refusal } from './wsl-move-driver-plan-export'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'
import { WSL_MOVE_TEXT_NOT_KEPT_DETAIL } from '#shared/wsl-move/wsl-move-driver-types'
import { unsavedTextRefusal } from './wsl-move-driver-unkept-text'

/**
 * Last stop before the commit: the windows take no more input and save, so nothing typed is lost to
 * the reload after it. A window that cannot save, or unsaved text no save keeps (an edited diff, a
 * file opened during the copy, for which the host has no tab), stops the move while it can go back.
 */
export async function saveWindowsBeforeCommit(
  deps: Pick<WslMoveDriverDeps, 'holdsUnsavedText'>,
  { scope }: Pick<WslMovePrepared, 'scope'>,
  migrationId: string
): Promise<void> {
  const { saved, unsavedFiles } = await lockWslMoveWindowsForCommit(migrationId)
  if (!saved) {
    const detail = 'window-not-saved'
    throw new WslMoveStop(
      detail,
      refusal('wsl_move_pause_failed', { detail, pauseReason: 'window' })
    )
  }
  const moves = (id: string): boolean =>
    scope.workspaceIds.includes(id) || scope.workspaceKeys.has(id)
  const lost = unsavedFiles.filter(
    (file) => !file.inSession || (moves(file.worktreeId) && deps.holdsUnsavedText?.(file) === false)
  )
  if (lost.length > 0) {
    throw new WslMoveStop(WSL_MOVE_TEXT_NOT_KEPT_DETAIL, unsavedTextRefusal(lost))
  }
}
