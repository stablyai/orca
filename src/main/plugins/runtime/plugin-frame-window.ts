import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { appWindows } from '../../window/app-window-registry'

/**
 * The secondary full window whose renderer is this WebContents: a plugin frame's host calls and
 * push channel arrive from it. Main's, a companion window's or a closed one's is null, so those
 * keep the main session's focus.
 */
export function pluginFrameWindowOf(webContentsId: number): string | null {
  const entry = appWindows().find((candidate) => candidate.webContentsId === webContentsId)
  return entry?.trust === 'full' && entry.windowKey !== MAIN_WINDOW_KEY ? entry.windowKey : null
}
