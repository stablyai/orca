import {
  WSL_MOVE_EARLIER_MOVE_WAITS_DETAIL,
  type WslMoveRefusal
} from '../../../../shared/wsl-move/wsl-move-driver-types'
import type { WslMoveUnsavedFile } from '../../../../shared/wsl-move/wsl-move-typing-lock'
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
export async function refuseForUnkeptText(): Promise<WslMoveRefusal | null> {
  const lost = (await wslMoveWindowUnsavedFiles('move')).filter((file) => !file.inSession)
  return lost.length > 0 ? unsavedTextRefusal(lost) : null
}

/** An earlier move waits for this text, which can be in a closed diff: names its workspaces too. */
export async function refuseForTextEarlierMoveWaitsFor(): Promise<WslMoveRefusal | null> {
  const lost = (await wslMoveWindowUnsavedFiles('late-rewrite')).filter((file) => !file.inSession)
  const named = lost.map((file) => ({
    ...file,
    path: file.workspaceName ? `${file.path} (${file.workspaceName})` : file.path
  }))
  return lost.length > 0
    ? { ...unsavedTextRefusal(named), detail: WSL_MOVE_EARLIER_MOVE_WAITS_DETAIL }
    : null
}
