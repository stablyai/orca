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

// Share startup discovery only within a bound; wedged requests must not pin ensureLoaded consumers to built-ins forever. Later consumers retry independently (src/main/git/remotes/coalesced-probe.ts).
const STARTUP_REQUEST_JOIN_WINDOW_MS = 10_000
const VALIDATOR_LOAD_RETRY_DELAYS_MS = [250, 500] as const
const VALIDATOR_RECOVERY_RETRY_MS = 2_000
const MAX_VALIDATOR_RECOVERY_ATTEMPTS = 3

const waitMs = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function loadValidatorWithRetries<Entry>(
  load: () => Promise<PluginContentEntryValidator<Entry>>
): Promise<PluginContentEntryValidator<Entry>> {
  let lastError: unknown
  for (let attempt = 0; attempt <= VALIDATOR_LOAD_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      return await load()
    } catch (error) {
      lastError = error
      const delay = VALIDATOR_LOAD_RETRY_DELAYS_MS[attempt]
      if (delay !== undefined) {
        await waitMs(delay)
      }
    }
  }
  throw lastError
}

type PluginContentEntryValidator<Entry> = (value: unknown) => value is Entry

type PluginContentListStoreOptions<Entry> = {
  /** Plural noun for logs, e.g. "language packs". */
  kind: string
  list: (api: PluginsApi) => (() => Promise<unknown>) | undefined
} & (
  | { isEntry: PluginContentEntryValidator<Entry>; loadIsEntry?: undefined }
  | { isEntry?: undefined; loadIsEntry: () => Promise<PluginContentEntryValidator<Entry>> }
)

/** One renderer list of a plugin content family, refetched whenever plugin content changes. */
export function createPluginContentListStore<Entry extends { id: string }>(
  options: PluginContentListStoreOptions<Entry>
) {
  let requestGeneration = 0
  let currentRequestInFlight = false
  let latestRequestStartedAt: number | null = null
  let changeSubscriptionStarted = false
  let validatorLoadFailed = false
  let validatorRecoveryAttempts = 0
  let validatorRecoveryTimer: ReturnType<typeof setTimeout> | null = null

  const clearValidatorRecoveryTimer = (): void => {
    if (validatorRecoveryTimer !== null) {
      clearTimeout(validatorRecoveryTimer)
      validatorRecoveryTimer = null
    }
  }

  const scheduleValidatorRecovery = (): void => {
    if (
      validatorRecoveryTimer !== null ||
      validatorRecoveryAttempts >= MAX_VALIDATOR_RECOVERY_ATTEMPTS
    ) {
      return
    }
    validatorRecoveryAttempts += 1
    validatorRecoveryTimer = setTimeout(() => {
      validatorRecoveryTimer = null
      // Only check the latest request so a stale superseded request can never stall recovery.
      if (validatorLoadFailed && !currentRequestInFlight) {
        void runFetch(true)
      }
    }, VALIDATOR_RECOVERY_RETRY_MS)
  }

  const runFetch = async (isRecovery: boolean): Promise<Entry[]> => {
    if (!isRecovery) {
      clearValidatorRecoveryTimer()
    }
    const generation = ++requestGeneration
    currentRequestInFlight = true
    latestRequestStartedAt = Date.now()
    const api = window.api?.plugins
    const list = api ? options.list(api) : undefined
    if (!list) {
      if (generation === requestGeneration) {
        currentRequestInFlight = false
        latestRequestStartedAt = null
        validatorLoadFailed = false
        validatorRecoveryAttempts = 0
        clearValidatorRecoveryTimer()
        useStore.setState({ entries: keepUnchangedEntries([]), loaded: true })
      }
      return []
    }
    try {
      const response = await list()
      let entries: Entry[]
      if (Array.isArray(response) && response.length > 0) {
        let isEntry: PluginContentEntryValidator<Entry>
        try {
          isEntry = options.isEntry ?? (await loadValidatorWithRetries(options.loadIsEntry))
        } catch (error) {
          // Fail-closed: preserve previously validated entries, settle loaded so readiness listeners do not hang, and retry recovery.
          console.warn(`[plugins] Failed to load validator for ${options.kind}:`, error)
          if (generation === requestGeneration) {
            validatorLoadFailed = true
            useStore.setState({ loaded: true })
            scheduleValidatorRecovery()
          }
          return useStore.getState().entries
        }
        entries = response.filter(isEntry)
      } else {
        entries = []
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
        validatorLoadFailed = false
        validatorRecoveryAttempts = 0
        clearValidatorRecoveryTimer()
        useStore.setState({ entries: keepUnchangedEntries(entries), loaded: true })
      }
      return entries
    } catch {
      if (isRecovery || validatorLoadFailed) {
        // Keep previously validated entries intact and resume recovery if an IPC refresh fails while validator recovery is active.
        if (generation === requestGeneration && validatorLoadFailed) {
          scheduleValidatorRecovery()
        }
        return useStore.getState().entries
      }
      if (generation === requestGeneration) {
        useStore.setState({ entries: keepUnchangedEntries([]), loaded: true })
      }
      return []
    } finally {
      if (generation === requestGeneration) {
        currentRequestInFlight = false
        latestRequestStartedAt = null
      }
    }
  }

  const useStore = create<PluginContentListState<Entry>>()(() => ({
    entries: [],
    loaded: false,
    fetchEntries: () => runFetch(false)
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
    if ((!state.loaded || validatorLoadFailed) && !joinable) {
      void state.fetchEntries()
    }
    if (!changeSubscriptionStarted && window.api?.plugins?.onChanged) {
      changeSubscriptionStarted = true
      window.api.plugins.onChanged((event) => {
        if (event?.contentPacksChanged ?? true) {
          validatorRecoveryAttempts = 0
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
