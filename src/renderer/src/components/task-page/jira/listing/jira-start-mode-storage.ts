/** What the start button on a Jira card does: open the new-workspace dialog, or start a chat in the selected workspace. */
export type JiraStartMode = 'workspace' | 'chat'

// Device-local, like the Jira view mode, rather than synced through ui.set.
const STORAGE_KEY = 'orca.jira.start-mode.v1'

export function loadJiraStartMode(): JiraStartMode {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'chat' ? 'chat' : 'workspace'
  } catch {
    return 'workspace'
  }
}

export function saveJiraStartMode(mode: JiraStartMode): void {
  try {
    // Storing only the non-default keeps a future default change from being pinned by old devices.
    if (mode === 'chat') {
      localStorage.setItem(STORAGE_KEY, 'chat')
    } else {
      localStorage.removeItem(STORAGE_KEY)
    }
  } catch {
    // The live setting stays usable when browser storage is unavailable or full.
  }
}
