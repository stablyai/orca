import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { normalizeGitHubSavedFilters } from '../../../shared/work-items/github-saved-filters'

type SavedFiltersStore = {
  getSettings: () => { githubSavedFilters?: unknown }
  updateSettings?: (
    updates: Partial<GlobalSettings>,
    options?: { notifyListeners?: boolean }
  ) => unknown
  flushPendingOrThrowAsync?: () => Promise<unknown>
}

function sameFilters(left: unknown, right: unknown): boolean {
  return (
    JSON.stringify(normalizeGitHubSavedFilters(left)) ===
    JSON.stringify(normalizeGitHubSavedFilters(right))
  )
}

/**
 * Call right after a saved filter write. Waits for it to reach disk. If that fails, the live list
 * goes back to `previous`, so other clients do not see a rejected edit and a retry still matches.
 */
export async function flushGitHubSavedFiltersOrRestore(
  store: SavedFiltersStore,
  previous: unknown
): Promise<void> {
  const written = store.getSettings().githubSavedFilters
  try {
    await store.flushPendingOrThrowAsync?.()
  } catch (error) {
    // Why the check: a later write that changed the list owns it now, so keep that write.
    if (sameFilters(store.getSettings().githubSavedFilters, written)) {
      store.updateSettings?.(
        { githubSavedFilters: normalizeGitHubSavedFilters(previous) },
        { notifyListeners: true }
      )
    }
    throw error
  }
}
