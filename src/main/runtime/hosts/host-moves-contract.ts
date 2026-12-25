import type { RuntimeHost } from '../construction/runtime-host-contract'
import type { RuntimeEvents } from '../events/runtime-events-contract'
import type { Late } from '../parts/late'
import type { SessionTabLists } from '../session-tabs/publication/session-tab-lists-contract'
import type { PtyHost } from '../terminal/lifecycle/pty-host-contract'
import type { PtyRegistry } from '../terminal/lifecycle/pty-registry-contract'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { TerminalStops } from '../terminal/stop/terminal-stops-contract'
import type { WorkspaceLookups } from '../workspaces/catalog/workspace-lookups-contract'
import type { RuntimeOrcadMigrationImport } from './migration/runtime-orcad-migration-import'

/** Moves workspaces and their terminals to another host. */
export type HostMoves = {
  readonly orcadMigration: RuntimeOrcadMigrationImport
}

export type HostMovesDeps = {
  host: RuntimeHost
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  ptyHost: PtyHost
  tabs: SessionTabLists
  stops: TerminalStops

  registry: Late<
    PtyRegistry,
    'refreshPtyWorktreeRecordsFromController' | 'refreshRecordsWithInventory'
  >
}

/** What the runtime service offers its callers from here. */
export const HOST_MOVES_API = ['orcadMigration', 'wslMoveTerminals'] as const
