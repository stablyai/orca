import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'

/** A chat tab's own pane key, stable across restarts; null when its ids are not valid pane ids. */
export function chatTabPaneKey(tabId: string, leafId: string): string | null {
  try {
    return makePaneKey(tabId, leafId)
  } catch {
    return null
  }
}
