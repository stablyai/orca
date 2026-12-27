import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getEnvironmentStorePath } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import type { Store } from '../../../persistence/loading-store/store'
import { watchFileAcrossReplacement } from '../../../filesystem/watcher-process/native-subscriptions/rebinding-file-watch'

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

// Bound renderer staleness when the registry is created or replaced without a native watch event.
const REGISTRY_REBIND_SWEEP_MS = 30_000

export function watchRuntimeEnvironmentPreference(
  store: PreferenceStore,
  userDataPath: string,
  // Renderers cache the catalog; CLI edits reach them only through this watch.
  onRegistryChanged: () => void = () => {}
): () => void {
  const repairPreference = async (): Promise<void> => {
    try {
      await readSettingsWithRuntimeEnvironmentPreference(store, userDataPath)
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
    clearImmediate(initialCheck)
    stopRegistryWatch()
  }
}

type SharedRegistryWatch = {
  watch: ReturnType<typeof watchFileAcrossReplacement>
  sweep: ReturnType<typeof setInterval>
  listeners: Set<() => void>
  /** A deferred watch takes its first snapshot later; writes before it fire no change. */
  seeded: boolean
  seedListeners: Set<() => void>
}

const sharedRegistryWatches = new Map<string, SharedRegistryWatch>()

/** Calls `onChanged` after any write to the saved-server registry, in-app or by the CLI. */
export function watchRuntimeEnvironmentRegistry(
  userDataPath: string,
  onChanged: () => void,
  owner: string,
  options?: { deferInitialBind?: boolean; onSeeded?: () => void }
): () => void {
  const storePath = getEnvironmentStorePath(userDataPath)
  const key = `${options?.deferInitialBind ? 'deferred' : 'immediate'}:${storePath}`
  let shared = sharedRegistryWatches.get(key)
  if (!shared) {
    const listeners = new Set<() => void>()
    const seedListeners = new Set<() => void>()
    const deferInitialBind = options?.deferInitialBind === true
    const watch = watchFileAcrossReplacement(
      storePath,
      () => {
        for (const listener of listeners) {
          listener()
        }
      },
      (error) => console.warn(`[runtime-environments] ${owner} watch failed:`, error),
      {
        deferInitialBind,
        onSeeded: () => {
          created.seeded = true
          for (const seedListener of seedListeners) {
            seedListeners.delete(seedListener)
            seedListener()
          }
        }
      }
    )
    const sweep = setInterval(() => void watch.refresh(), REGISTRY_REBIND_SWEEP_MS)
    sweep.unref?.()
    const created: SharedRegistryWatch = {
      watch,
      sweep,
      listeners,
      seeded: !deferInitialBind,
      seedListeners
    }
    shared = created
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
  const onSeeded = options?.onSeeded
  const seedListener = onSeeded
    ? (): void => {
        // A subscriber that left before its queued call runs is not told.
        if (closed) {
          return
        }
        try {
          onSeeded()
        } catch (error) {
          console.warn(`[runtime-environments] ${owner} registry seed listener failed:`, error)
        }
      }
    : null
  if (seedListener && shared.seeded) {
    queueMicrotask(seedListener)
  } else if (seedListener) {
    shared.seedListeners.add(seedListener)
  }
  return () => {
    if (closed) {
      return
    }
    closed = true
    shared.listeners.delete(listener)
    if (seedListener) {
      shared.seedListeners.delete(seedListener)
    }
    if (shared.listeners.size === 0 && sharedRegistryWatches.get(key) === shared) {
      sharedRegistryWatches.delete(key)
      clearInterval(shared.sweep)
      void shared.watch.close()
    }
  }
}
