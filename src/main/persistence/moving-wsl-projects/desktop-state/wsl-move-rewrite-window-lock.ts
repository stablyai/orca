/** The windows before a rewrite step that ends in their reload: locked, saved, their text kept. */
import { errorMessage } from '../../../../shared/errors/error-message'
import type { WslMoveCutover } from '../../../../shared/wsl-move/wsl-move-cutover'
import {
  lockWslMoveWindows,
  lockWslMoveWindowsForLateRewrite
} from '../quiescence/wsl-move-window-write-hold'
import { reloadKeepsUnsavedFiles } from '../terminal-state/wsl-move-unsaved-text'
import type { WslMoveMainRewriteStore } from './wsl-move-desktop-rewrite-stores'

let keepSavedText: (cutover: WslMoveCutover) => void = () => {}

/** Called with the windows' last save in the store and still held, so its text reaches the host too. */
export function setWslMoveSavedTextKeeper(keep: (cutover: WslMoveCutover) => void): void {
  keepSavedText = keep
}

/**
 * False when the step must wait for a later pass. `followsCommit`: it never waits, since the windows
 * were checked before the commit and may not keep the page from before it. `textKept`: an earlier
 * step of this move kept the text, a disk write that only a newer save is worth repeating for.
 */
export async function lockWindowsForRewriteStep(
  cutover: WslMoveCutover,
  windowState: NonNullable<WslMoveMainRewriteStore['windowState']>,
  followsCommit: boolean,
  textKept: boolean
): Promise<boolean> {
  if (followsCommit) {
    if (!(await lockWslMoveWindows()).saved) {
      console.warn('[wsl-move] A window did not save before the desktop rewrite')
    }
  } else {
    const lock = await lockWslMoveWindowsForLateRewrite((files) =>
      reloadKeepsUnsavedFiles(files, windowState())
    )
    if (!lock) {
      console.warn('[wsl-move] Desktop rewrite waits: a window has text its reload could lose')
      return false
    }
    if (lock === 'held' && textKept) {
      return true
    }
  }
  try {
    keepSavedText(cutover)
  } catch (error) {
    // The windows read the store once more after the rewrite, so this is no reason to stop it.
    console.warn('[wsl-move] Could not keep the last unsaved text:', errorMessage(error))
  }
  return true
}
