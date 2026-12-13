import { access } from 'node:fs/promises'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  defaultHostMcpSyncPaths,
  syncHostMcpServers,
  syncerLedgerPath,
  type HostMcpSyncPaths
} from '../agent-mcp-sync/host/host-mcp-sync'

/** The ledger and Codex block older orcads used for the run_local_command server. */
const RETIRED_SYNCER = 'orca-local-commands'

/**
 * Local commands were removed. A cloud workspace whose earlier orcad registered the
 * `orca local-command mcp` server keeps it in ~/.claude.json and ~/.codex/config.toml, and that
 * CLI command no longer exists, so each agent would show a failed MCP server. Syncing an empty set
 * under the old syncer removes only the entries its ledger says Orca wrote; a VM that never had
 * the server (no ledger) is left untouched.
 */
export async function retireLocalCommandMcpServer(
  paths: HostMcpSyncPaths = defaultHostMcpSyncPaths(getAppEnvironment().getPath('userData'))
): Promise<void> {
  const hadServer = await access(syncerLedgerPath(paths.ledger, RETIRED_SYNCER)).then(
    () => true,
    () => false
  )
  if (!hadServer) {
    return
  }
  await syncHostMcpServers(
    { claude: {}, codex: {}, syncer: RETIRED_SYNCER },
    { paths, resolves: async () => true, cloudNames: async () => new Set() }
  )
}
