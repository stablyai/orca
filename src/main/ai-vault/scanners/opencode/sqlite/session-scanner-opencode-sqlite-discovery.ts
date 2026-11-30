import { basename, extname, join } from 'node:path'
import type { AiVaultScanIssue } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { discoverFiles } from '../../../discovery/session-scanner-discovery'
import { splitOpenCodeSqliteCandidate } from '../../../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import { listOpenCodeSqliteSessionsViaWorker } from '../reader-transport/session-scanner-opencode-sqlite-worker-spawn'
import type {
  AiVaultScanOptions,
  FileWithMtime,
  SessionFileDiscovery
} from '../../../session-scanner-types'
import { scopeWalksAgentFiles } from '../../../scope/session-scope-cwd'

function sessionIdFromLegacyFilePath(filePath: string): string {
  return basename(filePath, extname(filePath))
}

/** Prefer SQLite candidates over stale legacy files sharing a session ID, before parsing either. */
export async function discoverOpenCodeSessions(args: {
  storageDir: string
  dbPaths: readonly string[]
  /** OpenCode 2 owns these sessions, so their leftover legacy files are hidden too. */
  opencode2Discovery: Promise<SessionFileDiscovery>
  limitPerAgent: number
  issues: AiVaultScanIssue[]
  scopePaths?: readonly string[]
  statCache?: AiVaultScanOptions['statCache']
  signal?: AbortSignal
}): Promise<SessionFileDiscovery> {
  const walksScope = scopeWalksAgentFiles('opencode', args.scopePaths)
  const listSqlite = (scopePaths?: readonly string[]) =>
    listOpenCodeSqliteSessionsViaWorker({
      dbPaths: args.dbPaths,
      limit: args.limitPerAgent,
      issues: args.issues,
      scopePaths,
      signal: args.signal
    })
  const [fileDiscovery, sqliteCandidates, sqliteScopeCandidates, opencode2] = await Promise.all([
    discoverFiles({
      rootDir: join(args.storageDir, 'session'),
      limit: args.limitPerAgent,
      agent: 'opencode',
      issues: args.issues,
      extensions: ['.json'],
      keepScopeFiles: walksScope,
      statCache: args.statCache,
      signal: args.signal
    }),
    listSqlite(),
    walksScope ? listSqlite(args.scopePaths) : undefined,
    args.opencode2Discovery
  ])

  const sqliteFiles = sqliteCandidates.map((c) => c.file)
  const sqliteScopeFiles = sqliteScopeCandidates?.map((c) => c.file)
  const sqliteSessionIds = new Set<string>()
  for (const file of [
    ...sqliteFiles,
    ...(sqliteScopeFiles ?? []),
    ...opencode2.files,
    ...(opencode2.scopeFiles ?? [])
  ]) {
    const parsed = splitOpenCodeSqliteCandidate(file.path)
    if (parsed) {
      sqliteSessionIds.add(parsed.sessionId)
    }
  }
  const withoutSqliteDuplicates = (files: readonly FileWithMtime[]): FileWithMtime[] =>
    files.filter((file) => !sqliteSessionIds.has(sessionIdFromLegacyFilePath(file.path)))
  const scopeFiles = walksScope
    ? [...withoutSqliteDuplicates(fileDiscovery.scopeFiles ?? []), ...(sqliteScopeFiles ?? [])]
    : undefined

  return {
    agent: 'opencode' as const,
    rootDir: fileDiscovery.rootDir,
    files: [...withoutSqliteDuplicates(fileDiscovery.files), ...sqliteFiles],
    ...(scopeFiles ? { scopeFiles } : {})
  }
}
