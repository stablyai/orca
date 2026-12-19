/**
 * A Move to a replaced distro's host can re-pair the host under the same environment id, or end
 * a re-take, without the window reloading or the host list changing; nothing else refetches the
 * host's projects then, so its rows stayed hidden until an unrelated host change.
 */
import { useAppStore } from '@/store'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'

/**
 * True when a live update ended a Move to host or finished a move. A Move to host's release that
 * fails after connecting (re-pairing) returns to the offer: that refetches too.
 */
function endedMoveToHost(
  previous: Record<string, WslMoveOrchestratorRecord>,
  next: Record<string, WslMoveOrchestratorRecord>
): boolean {
  return Object.entries(next).some(([key, record]) => {
    const before = previous[key]?.state.kind
    const now = record.state.kind
    return (
      before !== undefined &&
      before !== now &&
      (before === 'distro-replaced' ||
        now === 'done' ||
        (now === 'distro-replaced' && (before === 'pending' || before === 'moving')))
    )
  })
}

/** Refetches every host's projects and the moved list once such a change lands. */
export function refreshWslMoveHostCatalogs(
  previous: Record<string, WslMoveOrchestratorRecord>,
  next: Record<string, WslMoveOrchestratorRecord>
): void {
  if (endedMoveToHost(previous, next)) {
    refetchWslMoveHostCatalogs()
  }
}

/** Every host's projects and the moved list, refetched. */
export function refetchWslMoveHostCatalogs(): void {
  const store = useAppStore.getState()
  void Promise.allSettled([
    store.fetchReposForAllHosts(),
    store.fetchFolderWorkspacesForAllHosts(),
    store.fetchProjectGroupsForAllHosts(),
    store.fetchWslMovedProjects()
  ])
}
