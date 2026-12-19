import type { MainTerminalSurfacesHost } from './main-terminal-surfaces-host'
import { TerminalSurfaceIndex } from './terminal-surface-index'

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
