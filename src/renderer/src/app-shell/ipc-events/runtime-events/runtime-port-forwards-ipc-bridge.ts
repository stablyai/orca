import { appStoreActions } from '@/store/actions'
import type { RuntimeEnvironmentPortForwardSnapshot } from '#shared/remote-runtime/host-catalog/runtime-environment-port-forward-channel'
import { announceRestoredPortForwardMoves } from '@/lib/workspace-ports/server-port-forward-open'

function applySnapshot({
  environmentId,
  forwards,
  unrestored
}: RuntimeEnvironmentPortForwardSnapshot) {
  appStoreActions.setPortForwards(environmentId, forwards)
  appStoreActions.setUnrestoredPortForwards(environmentId, unrestored)
}

/** Mirrors paired servers' forwards into the store; a renderer reload re-reads the ones main still holds. */
export function registerRuntimePortForwardsIpcBridge(unsubs: (() => void)[]): void {
  const api = window.api.runtimeEnvironments.portForwards
  if (!api) {
    return
  }
  const pushed = new Set<string>()
  let stopped = false
  unsubs.push(() => {
    stopped = true
  })
  // Main holds moves until a window takes them, so a restore before this window loaded is still told.
  // Taken moves are shown even if this bridge stopped meanwhile: no other window will get them.
  const announceMoves = (): void => {
    void api
      .takeRestoredMoves()
      .then(announceRestoredPortForwardMoves)
      .catch((error) => console.error('Failed to read moved server port forwards:', error))
  }
  unsubs.push(
    api.onChanged((snapshot) => {
      pushed.add(snapshot.environmentId)
      applySnapshot(snapshot)
      if (snapshot.movesPending) {
        announceMoves()
      }
    })
  )
  announceMoves()
  void api
    .list()
    .then((snapshots) => {
      if (stopped) {
        return
      }
      for (const snapshot of snapshots) {
        if (!pushed.has(snapshot.environmentId)) {
          applySnapshot(snapshot)
        }
      }
    })
    .catch((error) => console.error('Failed to read forwarded server ports:', error))
}
