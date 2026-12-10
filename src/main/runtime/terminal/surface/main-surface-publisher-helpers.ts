// Helper factory and deferred-refresh state merger for MainSurfacePublisher.

import type { MainTerminalSurfacesHost } from './main-terminal-surfaces-host'
import { TerminalSurfaceIndex } from './terminal-surface-index'

/** Merge a suppressed refresh request into pending quit-deferred row refresh state. */
export function mergeDeferredSurfaceRefresh(
  current: 'all' | 'changed' | null,
  also: Set<string>,
  only: Iterable<string> | undefined,
  changedOnly: boolean
): 'all' | 'changed' | null {
  if (only === undefined) {
    return current === 'all' || !changedOnly ? 'all' : 'changed'
  }
  if (current !== 'all') {
    for (const worktreeId of only) {
      also.add(worktreeId)
    }
  }
  return current
}

export function createMainTerminalSurfaceIndex(
  host: MainTerminalSurfacesHost,
  onChanged: () => void
): TerminalSurfaceIndex {
  return new TerminalSurfaceIndex({
    reads: host.reads,
    hostIds: () => {
      const all =
        host.store()?.getAllWorkspaceSessionPartitionIds?.() ??
        host.store()?.getWorkspaceSessionHostIds?.() ??
        []
      return host.isExcludedPartition
        ? all.filter((hostId) => !host.isExcludedPartition?.(hostId))
        : all
    },
    homeHostId: host.homeHostId,
    savedSession: (hostId) => host.store()?.getWorkspaceSession?.(hostId) ?? null,
    cacheOwner: () => host.store(),
    onStateWritten: (listener) => host.store()?.onStateWritten?.(listener),
    routeListingToken: host.routeListingToken,
    generatedTitlesEnabled: () => host.store()?.getSettings?.().tabAutoGenerateTitle === true,
    onChanged
  })
}
