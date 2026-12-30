import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getEnvironmentStorePath } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import type { Store } from '../../../persistence/loading-store/store'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { pairingEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { watchFileAcrossReplacement } from '../../../filesystem/watcher-process/native-subscriptions/rebinding-file-watch'

type PreferenceStore = Pick<Store, 'getSettings' | 'updateSettings'>

/** The saved-server id a default worktree host depends on; null for local/SSH defaults. */
function defaultWorktreeHostEnvironmentId(settings: GlobalSettings): string | null {
  const parsed = parseExecutionHostId(settings?.defaultWorktreeHostId)
  // A relayed WSL host lives and dies with the pairing that relays it.
  return parsed?.kind === 'runtime' ? pairingEnvironmentId(parsed.environmentId) : null
}

function reconcileRuntimeEnvironmentPreference(
  store: PreferenceStore,
  environments: readonly { id: string }[]
): GlobalSettings {
  const settings = store.getSettings()
  const known = new Set(environments.map((environment) => environment.id))
  const updates: Partial<GlobalSettings> = {}
  const activeId = settings?.activeRuntimeEnvironmentId?.trim()
  if (activeId && !known.has(activeId)) {
    updates.activeRuntimeEnvironmentId = null
  }
  const defaultHostEnvironmentId = defaultWorktreeHostEnvironmentId(settings)
  if (defaultHostEnvironmentId && !known.has(defaultHostEnvironmentId)) {
    updates.defaultWorktreeHostId = null
  }
  if (Object.keys(updates).length === 0) {
    return settings
  }
  // A deleted default must not keep routing unrelated requests to its retired pairing,
  // nor stay selected as the default host for new worktrees.
  return store.updateSettings(updates, { notifyListeners: true })
}

export async function readSettingsWithRuntimeEnvironmentPreference(
  store: PreferenceStore,
  userDataPath: string
): Promise<GlobalSettings> {
  const settings = store.getSettings()
  if (!settings?.activeRuntimeEnvironmentId?.trim() && !defaultWorktreeHostEnvironmentId(settings)) {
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
const MISSING_REGISTRY_SWEEP_MS = 4_000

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
  listeners: Set<() => void>
  stopSweep: () => void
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
    let sweep: ReturnType<typeof setInterval> | undefined
    let sweepDelay: number | undefined
    const scheduleSweep = (): void => {
      const delay = watch.isMissing() ? MISSING_REGISTRY_SWEEP_MS : REGISTRY_REBIND_SWEEP_MS
      if (sweepDelay === delay) {
        return
      }
      clearInterval(sweep)
      sweepDelay = delay
      sweep = setInterval(() => {
        void watch.refresh().then(() => {
          if (listeners.size > 0) {
            scheduleSweep()
          }
        })
      }, delay)
      sweep.unref?.()
    }
    const watch = watchFileAcrossReplacement(
      storePath,
      () => {
        scheduleSweep()
        for (const listener of listeners) {
          listener()
        }
      },
      (error) => console.warn(`[runtime-environments] ${owner} watch failed:`, error),
      options
    )
    scheduleSweep()
    shared = { watch, listeners, stopSweep: () => clearInterval(sweep) }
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
      shared.stopSweep()
      void shared.watch.close()
    }
  }
}
