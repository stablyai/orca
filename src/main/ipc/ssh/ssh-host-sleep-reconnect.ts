import { loadedManagedOrcadTunnels } from '../../managed-server/lifecycle/orcad-managed-loaded-state'
import { getSshConnectionManager } from '../../ssh/targets/ssh-target-registry'
import { errorMessage } from '../../../shared/errors/error-message'
import { sshDesktopHost } from '../../ssh/application/ssh-desktop-host'

let powerMonitorUnsubscribe: (() => void) | null = null
let registeredGetUserDataPath: (() => string) | undefined

// macOS can wake before networking; allow one retry before declaring a link dead (#7773).
const RESUME_PROBE_TIMEOUT_MS = 5_000
const RESUME_PROBE_ATTEMPTS = 2

/** Real wake/unlock/online signals refresh a reconnect budget spent during silent macOS dark wakes. */
export function retrySshConnectionsAfterNetworkReturn(): void {
  const restarted = getSshConnectionManager()?.retryStalledReconnects() ?? []
  if (restarted.length > 0) {
    console.warn(`[ssh] Retrying ${restarted.length} stalled SSH reconnect(s) after wake/network`)
  }
  const getUserDataPath = registeredGetUserDataPath
  const tunnels = loadedManagedOrcadTunnels()
  if (!getUserDataPath || !tunnels) {
    return
  }
  // Probe transports that still appear connected after wake; keepalive may not detect them yet.
  void tunnels
    .recoverAfterHostResume(getUserDataPath(), {
      attempts: RESUME_PROBE_ATTEMPTS,
      timeoutMs: RESUME_PROBE_TIMEOUT_MS
    })
    .catch((err) => {
      console.warn(
        `[ssh] Failed to recover a managed Quibo tunnel after system resume: ${errorMessage(err)}`
      )
    })
}

export function registerPowerMonitorReconnect(getUserDataPath?: () => string): void {
  powerMonitorUnsubscribe?.()
  registeredGetUserDataPath = getUserDataPath
  powerMonitorUnsubscribe = sshDesktopHost().onHostResume(() =>
    retrySshConnectionsAfterNetworkReturn()
  )
}

export function unregisterPowerMonitorReconnect(): void {
  powerMonitorUnsubscribe?.()
  powerMonitorUnsubscribe = null
  registeredGetUserDataPath = undefined
}
