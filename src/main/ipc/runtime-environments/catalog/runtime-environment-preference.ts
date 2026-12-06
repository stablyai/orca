import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  listEnvironments,
  resolveEnvironment
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getEnvironmentStorePath } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import type { Store } from '../../../persistence/loading-store/store'
import { watchFileAcrossReplacement } from '../../filesystem/watcher-process/native-subscriptions/rebinding-file-watch'

type PreferenceStore = Pick<Store, 'getSettings' | 'updateSettings'>

export async function setRuntimeEnvironmentPreference(
  store: PreferenceStore,
  userDataPath: string,
  requested: unknown,
  originWebContentsId: number
): Promise<GlobalSettings> {
  if (requested !== null && typeof requested !== 'string') {
    throw new Error('Invalid default host for new projects')
  }
  const requestedId = requested?.trim()
  const environmentId = requestedId
    ? (await resolveEnvironment(userDataPath, requestedId)).id
    : null
  return store.updateSettings(
    { activeRuntimeEnvironmentId: environmentId },
    { notifyListeners: true, originWebContentsId }
  )
}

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

/** Calls `onChanged` after any write to the saved-server registry, in-app or by the CLI. */
export function watchRuntimeEnvironmentRegistry(
  userDataPath: string,
  onChanged: () => void,
  owner: string
): () => void {
  // Watch the file: macOS directory watches recursively stream Orca's own userData writes.
  const registryWatch = watchFileAcrossReplacement(
    getEnvironmentStorePath(userDataPath),
    onChanged,
    (error) => console.warn(`[runtime-environments] ${owner} watch failed:`, error)
  )
  const sweep = setInterval(() => void registryWatch.refresh(), REGISTRY_REBIND_SWEEP_MS)
  sweep.unref?.()
  return () => {
    clearInterval(sweep)
    void registryWatch.close()
  }
}
