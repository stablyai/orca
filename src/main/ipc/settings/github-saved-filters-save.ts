import type { Store } from '../../persistence/loading-store/store'
import {
  assertCurrentGitHubSavedFilters,
  normalizeGitHubSavedFilters,
  type GitHubSavedFilter
} from '../../../shared/work-items/github-saved-filters'

type SavedFiltersStore = {
  getSettings: () => { githubSavedFilters?: unknown }
  updateSettings?: (
    updates: { githubSavedFilters: GitHubSavedFilter[] },
    options?: { notifyListeners?: boolean; originWebContentsId?: number }
  ) => unknown
  runDurableMutation?: Store['runDurableMutation']
}

/**
 * Checks, writes and, on a disk failure, restores the list as one queued operation. A save waits for
 * the one before it to settle, so it never checks against, or rolls back to, a rejected list.
 */
export async function saveGitHubSavedFilters(
  store: SavedFiltersStore,
  filters: unknown,
  expected: unknown,
  originWebContentsId?: number
): Promise<void> {
  if (!store.updateSettings || !store.runDurableMutation) {
    throw new Error('runtime_unavailable')
  }
  const write = store.updateSettings.bind(store)
  const refusal = await store.runDurableMutation<{ error: unknown } | null>(() => {
    const previous = normalizeGitHubSavedFilters(store.getSettings().githubSavedFilters)
    try {
      assertCurrentGitHubSavedFilters(previous, expected)
    } catch (error) {
      // Why returned: a mutation that throws freezes all saving.
      return { value: { error }, persist: false }
    }
    write(
      { githubSavedFilters: normalizeGitHubSavedFilters(filters) },
      { notifyListeners: true, originWebContentsId }
    )
    return {
      value: null,
      // No origin, so the client that saved also reads the restored list.
      rollback: () => write({ githubSavedFilters: previous }, { notifyListeners: true })
    }
  })
  if (refusal) {
    throw refusal.error
  }
}
