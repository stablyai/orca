import { RuntimeWslMoveTerminalFacts } from '../workspaces/metadata/runtime-wsl-move-terminal-facts'
import type { HostMoves, HostMovesDeps } from './host-moves-contract'
import { RuntimeOrcadMigrationImport } from './migration/runtime-orcad-migration-import'

export class HostMovesPart implements HostMoves {
  readonly wslMoveTerminals = new RuntimeWslMoveTerminalFacts({
    getPty: (ptyId) => this.deps.records.ptysById.get(ptyId),
    paneKeyOf: (pty) => this.deps.records.paneOfPty(pty).paneKey,
    processStartedAt: ({ ptyId, incarnationId }) =>
      this.deps.records.terminalRunFacts.readProcessStartedAt(ptyId, incarnationId),
    surfaces: () => this.deps.mainSurfaces.publisher(),
    getResolvedWorktrees: () => this.deps.catalog.getResolvedWorktreeMap(),
    refreshPtyRecords: (worktrees, deadline) =>
      this.deps.registry().refreshPtyWorktreeRecordsFromController(worktrees, null, deadline),
    getLiveLocalPtyIds: (workspaceId) => this.livePtyIdsOnThisComputer(workspaceId),
    localSleep: () => this.deps.ptyHost.terminalLeases
  })

  readonly orcadMigration = new RuntimeOrcadMigrationImport({
    getStore: () => this.deps.host.store,
    requireStore: () => this.deps.host.requireStore(),
    catalogCommitted: () => {
      this.deps.catalog.invalidateResolvedWorktreeCache()
      this.deps.events.notifyReposChanged()
    },
    resolveWorkspace: (worktreeId) =>
      this.deps.catalog.resolveWorkspaceSelector(`id:${worktreeId}`),
    tabsImported: (worktreeId) => {
      const { tabs } = this.deps
      tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, { force: true })
      tabs.notifyMobileSessionTabsChanged(worktreeId)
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
