import { MAX_PANE_KEY_LEN } from '#shared/agent-hook-listener/listener-limits'
import { parseLegacyNumericPaneKey, parsePaneKey } from '#shared/workspace-layout/stable-pane-id'

// Durable caches reject legacy numeric keys; only stable pane IDs survive restart.
export function isValidPaneKey(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= MAX_PANE_KEY_LEN && parsePaneKey(value) !== null
  )
}

export function paneCacheKeyTabId(key: string): string | null {
  const paneKey = key.split('\0', 1)[0] ?? key
  return parsePaneKey(paneKey)?.tabId ?? parseLegacyNumericPaneKey(paneKey)?.tabId ?? null
}

export function paneCacheKeyMatchesTab(key: string, tabId: string): boolean {
  return paneCacheKeyTabId(key) === tabId
}
