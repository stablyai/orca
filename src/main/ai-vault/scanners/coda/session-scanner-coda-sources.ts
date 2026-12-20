import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AiVaultScanIssue } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultScanOptions, SessionFileDiscovery } from '../../session-scanner-types'
import { discoverStandaloneSqliteSessions } from '../opencode/sqlite/session-scanner-opencode-sqlite-discovery'

export function codaDatabaseDiscoveries(
  options: AiVaultScanOptions,
  wslHomeDirs: readonly string[],
  limit: number,
  issues: AiVaultScanIssue[]
): Promise<SessionFileDiscovery>[] {
  const codaHome = process.env.CODA_HOME?.trim() || join(homedir(), '.coda')
  const paths = options.codaDbPath
    ? [options.codaDbPath]
    : [join(codaHome, 'coda.db'), ...wslHomeDirs.map((home) => join(home, '.coda', 'coda.db'))]
  return paths.map((dbPath) =>
    discoverStandaloneSqliteSessions('coda', dbPath, options, limit, issues)
  )
}
