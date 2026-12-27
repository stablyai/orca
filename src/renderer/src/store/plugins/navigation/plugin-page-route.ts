import { create } from 'zustand'
import { isPluginPanelTabKey } from '../../../../../shared/plugins/frames/plugin-tab-key'

const STORAGE_KEY = 'orca.openPluginPage'
const KEEPS_LIST_KEY = 'orca.openPluginPage.keepsWorkspaceList'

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
 * view of its own: the Plugins view already hides the workspace list (unless the page keeps it) and the right sidebar, keeps
 * workspace shortcuts off, comes back after a restart and closes to the view before it.
 */
export const usePluginPageRoute = create<{ tabKey: string | null }>()(() => ({
  tabKey: readSavedPage()
}))

function save(key: string, value: string | null): void {
  try {
    if (value === null) {
      window.localStorage.removeItem(key)
    } else {
      window.localStorage.setItem(key, value)
    }
  } catch {
    // Storage can be blocked; only reopening the page after a restart is lost.
  }
}

/** Saved here, not with the view, so an Orca without pages opens the catalog instead. */
export function setPluginPageRoute(tabKey: string | null): void {
  usePluginPageRoute.setState({ tabKey })
  save(STORAGE_KEY, tabKey)
}

/** Whether the open page keeps the workspace list, saved so a restart draws it before plugins load. */
export function readPluginPageKeepsList(): boolean {
  try {
    return window.localStorage.getItem(KEEPS_LIST_KEY) !== null
  } catch {
    return false
  }
}

export function savePluginPageKeepsList(keeps: boolean): void {
  save(KEEPS_LIST_KEY, keeps ? '1' : null)
}

/** The view is open but shows a plugin's page, so going to it must still show its own content. */
export function pluginPageCovers(view: string): boolean {
  return view === 'plugins' && usePluginPageRoute.getState().tabKey !== null
}
