import { useEffect } from 'react'
import { create } from 'zustand'
import type { PluginsApi } from '../../../../../preload/api/plugins/plugin-host-api'
import { structuralValuesEqual } from '../../../../../shared/collections/structural-value-equality'
import { arrayElementsUnchanged } from '../../../lib/catalog-reconciliation/catalog-identity'

type PluginContentListState<Entry> = {
  entries: Entry[]
  loaded: boolean
  /** Resolves to what this request read, even when a newer request owns the store. */
  fetchEntries: () => Promise<Entry[]>
}

// Share startup discovery only within a bound; wedged requests must not pin ensureLoaded consumers to built-ins forever. Later consumers retry independently (main/git/coalesced-probe.ts).
const STARTUP_REQUEST_JOIN_WINDOW_MS = 10_000

/** One renderer list of a plugin content family, refetched whenever plugin content changes. */
export function createPluginContentListStore<Entry extends { id: string }>(options: {
  /** Plural noun for logs, e.g. "language packs". */
  kind: string
  list: (api: PluginsApi) => (() => Promise<unknown>) | undefined
  isEntry?: (value: unknown) => value is Entry
  /** Lazy validator loader so heavy schemas/tables stay off the boot graph when the list is empty. */
  loadIsEntry?: () => Promise<(value: unknown) => value is Entry>
}) {
  let requestGeneration = 0
  let latestRequestStartedAt: number | null = null
  let changeSubscriptionStarted = false

  const useStore = create<PluginContentListState<Entry>>()((set) => ({
    entries: [],
    loaded: false,
    fetchEntries: async () => {
      const generation = ++requestGeneration
      latestRequestStartedAt = Date.now()
      const api = window.api?.plugins
      const list = api ? options.list(api) : undefined
      if (!list) {
        if (generation === requestGeneration) {
          latestRequestStartedAt = null
          set({ entries: keepUnchangedEntries([]), loaded: true })
        }
        return []
      }
      try {
        const response = await list()
        let entries: Entry[] = []
        if (Array.isArray(response) && response.length > 0) {
          const isEntry = options.isEntry ?? (await options.loadIsEntry?.())
          entries = isEntry ? response.filter(isEntry) : []
        }
        // Why: a non-array response and a rejected member are different upstream bugs; keep them distinguishable in the log.
        if (!Array.isArray(response)) {
          console.warn(`[plugins] Ignoring non-array ${options.kind} list (${typeof response})`)
        } else if (entries.length !== response.length) {
          console.warn(
            `[plugins] Ignoring ${response.length - entries.length} of ${response.length} malformed ${options.kind}`
          )
        }
        if (generation === requestGeneration) {
          set({ entries: keepUnchangedEntries(entries), loaded: true })
        }
        return entries
      } catch {
        if (generation === requestGeneration) {
          set({ entries: keepUnchangedEntries([]), loaded: true })
        }
        return []
      } finally {
        if (generation === requestGeneration) {
          latestRequestStartedAt = null
        }
      }
    }
  }))

  // Refreshes rebuild every entry over IPC; reuse unchanged ones so subscribers (e.g. I18nProvider) stay quiet.
  function keepUnchangedEntries(next: Entry[]): Entry[] {
    const previous = useStore.getState().entries
    const previousById = new Map(previous.map((entry) => [entry.id, entry]))
    const reused = next.map((entry) => {
      const kept = previousById.get(entry.id)
      return kept && structuralValuesEqual(kept, entry) ? kept : entry
    })
    return arrayElementsUnchanged(reused, previous) ? previous : reused
  }

  function ensureLoaded(): void {
    const state = useStore.getState()
    const joinable =
      latestRequestStartedAt !== null &&
      Date.now() - latestRequestStartedAt < STARTUP_REQUEST_JOIN_WINDOW_MS
    if (!state.loaded && !joinable) {
      void state.fetchEntries()
    }
    if (!changeSubscriptionStarted && window.api?.plugins?.onChanged) {
      changeSubscriptionStarted = true
      window.api.plugins.onChanged((event) => {
        if (event?.contentPacksChanged ?? true) {
          void useStore.getState().fetchEntries()
        }
      })
    }
  }

  function useEntries(): Entry[] {
    const entries = useStore((state) => state.entries)
    useEffect(() => ensureLoaded(), [])
    return entries
  }

  return { useStore, ensureLoaded, useEntries }
}
