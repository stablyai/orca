import type { RuntimeApi } from '../parts/part-api'
import { RuntimeWslMoveTerminalFacts } from '../workspaces/metadata/runtime-wsl-move-terminal-facts'
import type { HOST_MOVES_API, HostMoves, HostMovesDeps } from './host-moves-contract'
import { RuntimeOrcadMigrationImport } from './migration/runtime-orcad-migration-import'

export class HostMovesPart implements HostMoves, RuntimeApi<typeof HOST_MOVES_API> {
  readonly wslMoveTerminals = new RuntimeWslMoveTerminalFacts({
    getPty: (ptyId) => this.deps.records.ptysById.get(ptyId),
    paneKeyOf: (pty) => this.deps.records.paneOfPty(pty).paneKey,
    getResolvedWorktrees: () => this.deps.catalog.getResolvedWorktreeMap(),
    refreshPtyRecords: (worktrees, deadline) =>
      this.deps.registry().refreshPtyWorktreeRecordsFromController(worktrees, null, deadline),
    getLiveLocalPtyIds: (workspaceId) => this.livePtyIdsOnThisComputer(workspaceId)
  })

  readonly orcadMigration = new RuntimeOrcadMigrationImport({
    getStore: () => this.deps.host.store,
    requireStore: () => this.deps.host.requireStore(),
    catalogCommitted: () => {
      this.deps.catalog.invalidateResolvedWorktreeCache()
      this.deps.events.notifyReposChanged()
    },
    hasLiveShells: (workspaceId) => this.livePtyIdsOnThisComputer(workspaceId).size > 0,
    canListProcesses: () => Boolean(this.deps.ptyHost.ptyController?.listProcesses),
    refreshTerminalInventory: async () =>
      this.deps
        .registry()
        .refreshRecordsWithInventory([
          ...(await this.deps.catalog.getResolvedWorktreeMap()).values()
        ])
  })

  constructor(private readonly deps: HostMovesDeps) {}

  /** A same-id SSH twin's terminals are another host's, so neither move may count them. */
  private livePtyIdsOnThisComputer(workspaceId: string): Set<string> {
    return this.deps.stops.getLivePtyIdsForWorktree(workspaceId, 'every', undefined, {
      resolvedConnectionId: null
    })
  }
}
