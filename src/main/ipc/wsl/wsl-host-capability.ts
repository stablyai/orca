import type { WslHostCapability } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { Store } from '../../persistence/loading-store/store'
import { wslHostsAcceptNewWork } from '../../wsl/host-lifecycle/wsl-host-gate'
import { wslMoveAutoMovesBridgeProjectsFor } from '../../wsl/host-lifecycle/wsl-move-auto-move-policy'
import { wslBridgeOffline } from '../../wsl/host-lifecycle/wsl-bridge-offline'

/** What the window reads about WSL hosts for this run: what it may offer, and Stage 2/offline. */
export function wslHostCapability(
  wsl: { hasServerFiles: () => boolean },
  store: Store
): WslHostCapability {
  return {
    serverFiles: wsl.hasServerFiles(),
    acceptsNewWork: wslHostsAcceptNewWork(),
    autoMovesBridgeProjects: wslMoveAutoMovesBridgeProjectsFor(store),
    bridgeOffline: wslBridgeOffline()
  }
}
