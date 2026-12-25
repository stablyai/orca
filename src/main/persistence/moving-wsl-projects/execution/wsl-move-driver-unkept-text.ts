import type { WslMoveRefusal } from '../../../../shared/wsl-move/wsl-move-driver-types'
import type {
  WslMoveTypingLockReason,
  WslMoveUnsavedFile
} from '../../../../shared/wsl-move/wsl-move-typing-lock'
import { wslMoveWindowUnsavedFiles } from '../quiescence/wsl-move-window-write-hold'

export const WSL_MOVE_TEXT_NOT_KEPT_DETAIL = 'unsaved-text-not-kept'

export function unsavedTextRefusal(lost: readonly WslMoveUnsavedFile[]): WslMoveRefusal {
  return {
    outcome: 'refused',
    code: 'wsl_move_scope_changed',
    detail: WSL_MOVE_TEXT_NOT_KEPT_DETAIL,
    reasons: [...new Set(lost.map(({ path }) => path))]
  }
}

/** Before anything pauses: text no save keeps would only stop the move after the whole copy. */
export async function refuseForUnkeptText(
  reason: WslMoveTypingLockReason
): Promise<WslMoveRefusal | null> {
  const lost = (await wslMoveWindowUnsavedFiles(reason)).filter((file) => !file.inSession)
  return lost.length > 0 ? unsavedTextRefusal(lost) : null
}
