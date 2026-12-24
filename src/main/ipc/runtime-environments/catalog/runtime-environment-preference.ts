import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getEnvironmentStorePath } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import type { Store } from '../../../persistence/loading-store/store'
import { watchFileAcrossReplacement } from '../../filesystem/watcher-process/native-subscriptions/rebinding-file-watch'
import { onRuntimeEnvironmentRemoved } from './runtime-environment-removal-hooks'
import { readSavedRuntimeEnvironmentIds } from './runtime-environment-saved-ids'

type PreferenceStore = Pick<Store, 'getSettings' | 'updateSettings'>

function reconcileRuntimeEnvironmentPreference(
  store: PreferenceStore,
  environments: readonly { id: string }[]
): GlobalSettings {
  const settings = store.getSettings()
  const activeId = settings?.activeRuntimeEnvironmentId?.trim()
  if (!activeId || environments.some((environment) => environment.id === activeId)) {
    return settings
  }
  // A deleted default must not keep routing unrelated requests to its retired pairing.
  return store.updateSettings({ activeRuntimeEnvironmentId: null }, { notifyListeners: true })
}

export async function readSettingsWithRuntimeEnvironmentPreference(
  store: PreferenceStore,
  userDataPath: string
): Promise<GlobalSettings> {
  const settings = store.getSettings()
  if (!settings?.activeRuntimeEnvironmentId?.trim()) {
    return settings
  }
  let environments: { id: string }[]
  try {
    // An unavailable registry cannot prove the selected host was removed.
    environments = await listEnvironments(userDataPath, { requireStoreFile: true })
  } catch {
    // Why: the lookup waited, so the settings may have changed since they were read above.
    return store.getSettings()
  }
  return reconcileRuntimeEnvironmentPreference(store, environments)
}

function pruneDirectPreferences(store: PreferenceStore, keep: (id: string) => boolean): void {
  const ids = store.getSettings()?.pairedRuntimeDirectServerIds
  if (!Array.isArray(ids) || !ids.length) {
    return
  }
  const retained = ids.filter(keep)
  if (retained.length !== ids.length) {
    store.updateSettings({ pairedRuntimeDirectServerIds: retained }, { notifyListeners: true })
  }
}

// Bound renderer staleness when the registry is created or replaced without a native watch event.
const REGISTRY_REBIND_SWEEP_MS = 30_000

export function watchRuntimeEnvironmentPreference(
  store: PreferenceStore,
  userDataPath: string,
  // Renderers cache the catalog; CLI edits reach them only through this watch.
  onRegistryChanged: () => void = () => {}
): () => void {
  const stopRemoval = onRuntimeEnvironmentRemoved((removed) => {
    pruneDirectPreferences(store, (id) => id !== removed)
  })
  let stopped = false
  const repairPreference = async (): Promise<void> => {
    try {
      await readSettingsWithRuntimeEnvironmentPreference(store, userDataPath)
      // CLI removals have no in-process event. Never apply an old registry to a newer selection.
      const ids = store.getSettings()?.pairedRuntimeDirectServerIds
      if (ids?.length) {
        const saved = await readSavedRuntimeEnvironmentIds(userDataPath)
        if (!stopped && saved && ids === store.getSettings().pairedRuntimeDirectServerIds) {
          pruneDirectPreferences(store, (id) => saved.has(id))
        }
      }
    } catch (error) {
      console.warn('[runtime-environments] Active Server preference repair failed:', error)
    }
  }
  // Reconcile changes made while the native watch was being installed.
  const initialCheck = setImmediate(repairPreference)
  const stopRegistryWatch = watchRuntimeEnvironmentRegistry(
    userDataPath,
    async () => {
      await repairPreference()
      onRegistryChanged()
    },
    'Active Server preference'
  )
  return () => {
    stopped = true
    stopRemoval()
    clearImmediate(initialCheck)
    stopRegistryWatch()
  }
}

type SharedRegistryWatch = {
  watch: ReturnType<typeof watchFileAcrossReplacement>
  sweep: ReturnType<typeof setInterval>
  listeners: Set<() => void>
}

const sharedRegistryWatches = new Map<string, SharedRegistryWatch>()

/** Calls `onChanged` after any write to the saved-server registry, in-app or by the CLI. */
export function watchRuntimeEnvironmentRegistry(
  userDataPath: string,
  onChanged: () => void,
  owner: string,
  options?: { deferInitialBind?: boolean }
): () => void {
  const storePath = getEnvironmentStorePath(userDataPath)
  const key = `${options?.deferInitialBind ? 'deferred' : 'immediate'}:${storePath}`
  let shared = sharedRegistryWatches.get(key)
  if (!shared) {
    const listeners = new Set<() => void>()
    const watch = watchFileAcrossReplacement(
      storePath,
      () => {
        for (const listener of listeners) {
          listener()
        }
      },
      (error) => console.warn(`[runtime-environments] ${owner} watch failed:`, error),
      options
    )
    const sweep = setInterval(() => void watch.refresh(), REGISTRY_REBIND_SWEEP_MS)
    sweep.unref?.()
    shared = { watch, sweep, listeners }
    sharedRegistryWatches.set(key, shared)
  }
  const listener = (): void => {
    try {
      onChanged()
    } catch (error) {
      console.warn(`[runtime-environments] ${owner} registry listener failed:`, error)
    }
  }
  shared.listeners.add(listener)
  let closed = false
  return () => {
    if (closed) {
      return
    }
    closed = true
    shared.listeners.delete(listener)
    if (shared.listeners.size === 0 && sharedRegistryWatches.get(key) === shared) {
      sharedRegistryWatches.delete(key)
      clearInterval(shared.sweep)
      void shared.watch.close()
    }
  }
}
