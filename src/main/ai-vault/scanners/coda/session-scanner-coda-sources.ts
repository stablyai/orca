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
  const paths = options.codaDbPath
    ? [options.codaDbPath]
    : [homedir(), ...wslHomeDirs].map((home) => join(home, '.coda', 'coda.db'))
  return paths.map((dbPath) =>
    discoverStandaloneSqliteSessions('coda', dbPath, options, limit, issues)
  )
}
