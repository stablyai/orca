import { lockWslMoveWindowsForCommit } from '../quiescence/wsl-move-window-write-hold'
import { WslMoveStop } from './wsl-move-driver-exit-recheck'
import { refusal } from './wsl-move-driver-plan-export'
import { WSL_MOVE_TEXT_NOT_KEPT_DETAIL } from '#shared/wsl-move/wsl-move-driver-types'
import { unsavedFilesNotKept } from '../terminal-state/wsl-move-unsaved-text'
import { unsavedTextRefusal } from './wsl-move-driver-unkept-text'

/**
 * Last stop before the commit: the windows take no more input and save, so nothing typed is lost to
 * the reload after it. A window that cannot save, or unsaved text no save keeps (an edited diff, a
 * file opened during the copy, for which the host has no tab), stops the move while it can go back.
 */
export async function saveWindowsBeforeCommit(migrationId: string): Promise<void> {
  const { saved, unsavedFiles } = await lockWslMoveWindowsForCommit(migrationId)
  if (!saved) {
    const detail = 'window-not-saved'
    throw new WslMoveStop(
      detail,
      refusal('wsl_move_pause_failed', { detail, pauseReason: 'window' })
    )
  }
  const lost = unsavedFilesNotKept(unsavedFiles)
  if (lost.length > 0) {
    throw new WslMoveStop(WSL_MOVE_TEXT_NOT_KEPT_DETAIL, unsavedTextRefusal(lost))
  }
}
