import type { Store } from '../../persistence/loading-store/store'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getRuntimeEnvironmentRegistryRoot } from '../../ipc/runtime-environments/catalog/runtime-environment-registry-root'
import { readSavedRuntimeEnvironmentIds } from '../../ipc/runtime-environments/catalog/runtime-environment-saved-ids'
import { watchRuntimeEnvironmentRegistry } from '../../ipc/runtime-environments/catalog/runtime-environment-preference'
import {
  closeRemoteRuntimeRequestConnection,
  getRuntimeEnvironmentStatusOwner
} from '../../ipc/runtime-environments/connections/runtime-environment-request-connections'
import { isRuntimeEnvironmentManuallyDisconnected } from '../../ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect'
import { holdLaunchReconnectOptOuts } from '../../ipc/ssh/ssh-host-user-disconnect'
import { isGatedOffWslHost } from '../../wsl/host-lifecycle/wsl-host-gate'

/** Serve has no window to activate saved-server status for its paired phones. */
export function startHeadlessRuntimeEnvironmentStatus(store: Store): () => void {
  const userDataPath = getRuntimeEnvironmentRegistryRoot()
  const owned = new Set<string>()
  let stopped = false
  let running = false
  let pending = false
  const launchHolds = holdLaunchReconnectOptOuts(store.getSshTargets?.() ?? [], userDataPath)

  const reconcile = async (): Promise<void> => {
    const saved = await readSavedRuntimeEnvironmentIds(userDataPath)
    if (stopped || !saved) {
      return
    }
    for (const id of owned) {
      if (!saved.has(id)) {
        owned.delete(id)
        closeRemoteRuntimeRequestConnection(id)
      }
    }
    const environments = await listEnvironments(userDataPath)
    if (stopped) {
      return
    }
    await Promise.all(
      environments.map(async (environment) => {
        if (
          isRuntimeEnvironmentManuallyDisconnected(environment.id) ||
          isGatedOffWslHost(environment)
        ) {
          return
        }
        owned.add(environment.id)
        try {
          const owner = await getRuntimeEnvironmentStatusOwner(userDataPath, environment.id)
          if (stopped) {
            closeRemoteRuntimeRequestConnection(environment.id)
          } else if (!isRuntimeEnvironmentManuallyDisconnected(environment.id)) {
            owner.activate()
          }
        } catch (error) {
          console.warn('[runtime-environments] Headless status activation failed:', error)
        }
      })
    )
  }
  const refresh = async (): Promise<void> => {
    pending = true
    if (running || stopped) {
      return
    }
    running = true
    try {
      await launchHolds
      while (pending && !stopped) {
        pending = false
        try {
          await reconcile()
        } catch (error) {
          console.warn('[runtime-environments] Headless status reconciliation failed:', error)
        }
      }
    } catch (error) {
      console.warn('[runtime-environments] Headless launch reconnect holds failed:', error)
    } finally {
      running = false
    }
  }
  const stopWatch = watchRuntimeEnvironmentRegistry(
    userDataPath,
    () => void refresh(),
    'Headless server status'
  )
  void refresh()
  return () => {
    stopped = true
    stopWatch()
    for (const id of owned) {
      closeRemoteRuntimeRequestConnection(id)
    }
    owned.clear()
  }
}
