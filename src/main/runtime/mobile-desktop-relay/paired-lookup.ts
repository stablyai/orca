import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import type { ServerWorktreeRows } from './mobile-relay-host-catalog'
import type { PairedWorktreeIndex } from './paired-worktree-index'
import { parseExecutionHostId } from '../../../shared/execution-host/execution-host'
import { resolvePairedWorktreeId, type PairedWorktreeResolution } from './paired-worktree-lookup'
export type { PairedWorktreeResolution }

/** The paired worktree id a host id names; a host that is not a paired runtime answers null. */
export function resolvePairedWorktreeIdForHost(
  hosts: MobileDesktopRelayHosts,
  serverRows: ServerWorktreeRows,
  worktreeIndex: PairedWorktreeIndex,
  missFetchedAt: Map<string, number>,
  now: (() => number) | undefined,
  hostId: ExecutionHostId,
  instanceId: string
): Promise<PairedWorktreeResolution | null> {
  const parsed = parseExecutionHostId(hostId)
  return parsed?.kind === 'runtime'
    ? resolvePairedWorktreeId(
        {
          hosts,
          serverRows,
          worktreeIndex,
          missFetchedAt,
          ...(now ? { now } : {})
        },
        parsed.environmentId,
        instanceId
      )
    : Promise.resolve(null)
}
