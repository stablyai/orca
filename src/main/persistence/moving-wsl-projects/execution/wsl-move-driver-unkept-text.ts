import {
  WSL_MOVE_EARLIER_MOVE_WAITS_DETAIL,
  type WslMoveRefusal
} from '../../../../shared/wsl-move/wsl-move-driver-types'
import type { WslMoveUnsavedFile } from '../../../../shared/wsl-move/wsl-move-typing-lock'
import { wslMoveWindowUnsavedFiles } from '../quiescence/wsl-move-window-write-hold'
import { unsavedFilesReloadLoses } from '../terminal-state/wsl-move-unsaved-text'

export const WSL_MOVE_TEXT_NOT_KEPT_DETAIL = 'unsaved-text-not-kept'

export function unsavedTextRefusal(
  lost: readonly WslMoveUnsavedFile[],
  detail = WSL_MOVE_TEXT_NOT_KEPT_DETAIL
): WslMoveRefusal {
  // The text can be in a closed diff view, which only its workspace's name helps to find.
  const names = lost.map(({ path, workspaceName }) =>
    workspaceName ? `${path} (${workspaceName})` : path
  )
  return {
    outcome: 'refused',
    code: 'wsl_move_scope_changed',
    detail,
    reasons: [...new Set(names)]
  }
}

/** Before anything pauses: text no save keeps would only stop the move after the whole copy. */
export async function refuseForUnkeptText(): Promise<WslMoveRefusal | null> {
  const lost = (await wslMoveWindowUnsavedFiles('move')).filter((file) => !file.inSession)
  return lost.length > 0 ? unsavedTextRefusal(lost) : null
}

/** An earlier move waits for this text, by the rule its late rewrite waits by. */
export async function refuseForTextEarlierMoveWaitsFor(): Promise<WslMoveRefusal | null> {
  const lost = unsavedFilesReloadLoses(await wslMoveWindowUnsavedFiles('late-rewrite'))
  return lost.length > 0 ? unsavedTextRefusal(lost, WSL_MOVE_EARLIER_MOVE_WAITS_DETAIL) : null
}
