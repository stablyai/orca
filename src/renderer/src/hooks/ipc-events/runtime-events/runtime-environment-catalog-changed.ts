import { useAppStore } from '../../../store/index'
import { refreshRuntimeEnvironmentCatalog } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'

/**
 * `orca environment add/rm` edits the registry without any renderer request (#25251). A just-added
 * environment has no status yet, so the store subscriber never counts it as reachable and its
 * worktrees stay hidden until Settings or the host menu probes it (#55586).
 */
export function refreshCatalogAndProbeAddedEnvironments(isStopped: () => boolean): void {
  void refreshRuntimeEnvironmentCatalog().then(() => {
    if (isStopped()) {
      return
    }
    const state = useAppStore.getState()
    for (const environment of state.runtimeEnvironments) {
      if (state.runtimeStatusByEnvironmentId.has(environment.id)) {
        continue
      }
      void state.refreshRuntimeEnvironmentStatus(environment.id)
    }
  })
}
