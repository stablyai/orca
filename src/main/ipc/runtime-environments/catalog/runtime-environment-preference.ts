import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getEnvironmentStorePath } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import type { Store } from '../../../persistence/loading-store/store'
import { watchFileAcrossReplacement } from '../../filesystem/watcher-process/native-subscriptions/rebinding-file-watch'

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
  deferredInitialBind: boolean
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
  let shared = sharedRegistryWatches.get(storePath)
  if (!shared) {
    const listeners = new Set<() => void>()
    // Watch the file once per userDataPath so multiple subscribers share one fs.watch + 30s sweep.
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
    shared = {
      watch,
      sweep,
      listeners,
      deferredInitialBind: options?.deferInitialBind === true
    }
    sharedRegistryWatches.set(storePath, shared)
  } else if (shared.deferredInitialBind && options?.deferInitialBind !== true) {
    shared.deferredInitialBind = false
    void shared.watch.refresh()
  }
  shared.listeners.add(onChanged)
  let closed = false
  return () => {
    if (closed) {
      return
    }
    closed = true
    shared.listeners.delete(onChanged)
    if (shared.listeners.size === 0 && sharedRegistryWatches.get(storePath) === shared) {
      sharedRegistryWatches.delete(storePath)
      clearInterval(shared.sweep)
      void shared.watch.close()
    }
  }
}
