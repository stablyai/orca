import { create } from 'zustand'
import { isPluginPanelTabKey } from '../../../../../shared/plugins/frames/plugin-tab-key'

const STORAGE_KEY = 'orca.openPluginPage'

function readSavedPage(): string | null {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY)
    return saved !== null && isPluginPanelTabKey(saved) ? saved : null
  } catch {
    return null
  }
}

/**
 * The plugin page the Plugins view shows, by tab key; null shows the plugin catalog. A page has no
 * view of its own: the Plugins view already hides the workspace list and the right sidebar, keeps
 * workspace shortcuts off, comes back after a restart and closes to the view before it.
 */
export const usePluginPageRoute = create<{ tabKey: string | null }>()(() => ({
  tabKey: readSavedPage()
}))

/** Saved here, not with the view, so an Orca without pages opens the catalog instead. */
export function setPluginPageRoute(tabKey: string | null): void {
  usePluginPageRoute.setState({ tabKey })
  try {
    if (tabKey === null) {
      window.localStorage.removeItem(STORAGE_KEY)
    } else {
      window.localStorage.setItem(STORAGE_KEY, tabKey)
    }
  } catch {
    // Storage can be blocked; only reopening the page after a restart is lost.
  }
}

/** The view is open but shows a plugin's page, so going to it must still show its own content. */
export function pluginPageCovers(view: string): boolean {
  return view === 'plugins' && usePluginPageRoute.getState().tabKey !== null
}
