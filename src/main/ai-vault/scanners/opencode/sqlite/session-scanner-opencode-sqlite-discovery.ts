import { basename, dirname, extname, join } from 'node:path'
import { isSelectedSessionFile } from '../../../session-scanner-selection'
import type { AiVaultScanIssue } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { discoverFiles } from '../../../discovery/session-scanner-discovery'
import { splitOpenCodeSqliteCandidate } from '../../../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import { isOpenCodeV2DatabaseName } from '../../../../../shared/agent-session/lifecycle/provider-handles/opencode-database-name'
import {
  listForHost,
  listOpenCodeSqliteSessionsViaWorker,
  readStoredOpenCodeSessionIdsViaWorker
} from '../reader-transport/session-scanner-opencode-sqlite-worker-spawn'
import { wslGatedAccess } from '../../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { isMissingTranscriptPathError } from '../../../discovery/session-path-absence'
import {
  recordSessionScanIssue,
  scanIssueTextFromError
} from '../../../parsing/session-scan-issues'
import { throwIfAiVaultScanCancelled } from '../../../scan-lifecycle/ai-vault-scan-cancellation'
import { throwIfSignalAborted } from '../../../../../shared/concurrency/abort-signal-reason'
import type {
  AiVaultScanOptions,
  FileWithMtime,
  SessionFileDiscovery
} from '../../../session-scanner-types'
import { scopeOnlyScan, scopeWalksAgentFiles } from '../../../scope/session-scope-cwd'

export async function discoverStandaloneSqliteSessions(
  agent: 'zcode' | 'devin',
  dbPath: string,
  options: AiVaultScanOptions,
  limit: number,
  issues: AiVaultScanIssue[]
): Promise<SessionFileDiscovery> {
  const rootDir = agent === 'devin' ? dirname(dbPath) : dbPath
  const sqliteContainer = agent === 'devin' ? { path: dbPath, fullyEnumerated: false } : undefined
  const empty = { agent, rootDir, files: [], sqliteContainer }
  try {
    if (!(await wslGatedAccess(dbPath, 'scan', options.signal))) {
      return empty
    }
  } catch (error) {
    throwIfAiVaultScanCancelled(options.signal)
    if (!isMissingTranscriptPathError(error)) {
      recordSessionScanIssue(issues, {
        agent,
        kind: 'scope',
        path: dbPath,
        ...scanIssueTextFromError(error)
      })
    }
    return empty
  }
  const dbIssues: AiVaultScanIssue[] = []
  const skipRecent = scopeOnlyScan(options)
  const list = (scopePaths?: readonly string[]) =>
    listForHost({
      agent,
      dbPaths: [dbPath],
      limit,
      issues: dbIssues,
      scopePaths,
      selectedSessionId: agent === 'zcode' ? options.selectedSessionId : undefined,
      signal: options.signal
    }).then((candidates) => candidates.map(({ file }) => file))
  const [files, scopeFiles] = await Promise.all([
    skipRecent ? [] : list(),
    scopeWalksAgentFiles(agent, options.scopePaths) ? list(options.scopePaths) : undefined
  ])
  for (const issue of dbIssues) {
    recordSessionScanIssue(issues, issue)
  }
  if (sqliteContainer) {
    sqliteContainer.fullyEnumerated = !skipRecent && limit === Infinity && dbIssues.length === 0
  }
  return {
    ...empty,
    files,
    ...(agent === 'zcode' && options.selectedSessionId
      ? {
          selectedFiles: files.filter((file) =>
            isSelectedSessionFile(options.selectedSessionId, agent, file.path)
          )
        }
      : {}),
    ...(scopeFiles ? { scopeFiles } : {})
  }
}

function sessionIdFromLegacyFilePath(filePath: string): string {
  return basename(filePath, extname(filePath))
}

/** Legacy files whose session a database holds, even past the listing limit (#53296). */
async function storedLegacySessionIds(
  dbPaths: readonly string[],
  legacy: SessionFileDiscovery,
  signal: AbortSignal | undefined
): Promise<string[]> {
  const sessionIds = [
    ...new Set(
      [...legacy.files, ...(legacy.scopeFiles ?? []), ...(legacy.selectedFiles ?? [])].map((file) =>
        sessionIdFromLegacyFilePath(file.path)
      )
    )
  ]
  if (sessionIds.length === 0) {
    return []
  }
  const stored = await Promise.all(
    dbPaths.map((dbPath) =>
      readStoredOpenCodeSessionIdsViaWorker({ dbPath, sessionIds }, signal).catch(() => {
        throwIfSignalAborted(signal)
        // The listed sessions still hide their own legacy files.
        return []
      })
    )
  )
  return stored.flat()
}

/** Prefer SQLite candidates over stale legacy files sharing a session ID, before parsing either. */
export async function discoverOpenCodeSessions(args: {
  storageDir: string
  dbPaths: readonly string[]
  /** OpenCode 2 owns these sessions, so their leftover legacy files are hidden too. */
  opencode2Discovery: Promise<SessionFileDiscovery>
  limitPerAgent: number
  issues: AiVaultScanIssue[]
  selectedSessionId?: string
  scopePaths?: readonly string[]
  scopeOnly?: boolean
  statCache?: AiVaultScanOptions['statCache']
  signal?: AbortSignal
}): Promise<SessionFileDiscovery> {
  const walksScope = scopeWalksAgentFiles('opencode', args.scopePaths)
  const skipRecent = scopeOnlyScan(args)
  // Beta databases hold only v2 sessions, so v1 listings skip them.
  const v1DbPaths = args.dbPaths.filter((path) => !isOpenCodeV2DatabaseName(basename(path)))
  const listSqlite = (scopePaths?: readonly string[]) =>
    listOpenCodeSqliteSessionsViaWorker({
      dbPaths: v1DbPaths,
      limit: args.limitPerAgent,
      issues: args.issues,
      scopePaths,
      selectedSessionId: args.selectedSessionId,
      signal: args.signal
    })
  const legacyDiscovery = discoverFiles({
    rootDir: join(args.storageDir, 'session'),
    limit: args.limitPerAgent,
    agent: 'opencode',
    issues: args.issues,
    extensions: ['.json'],
    keepScopeFiles: walksScope,
    selectedSessionId: args.selectedSessionId,
    statCache: args.statCache,
    signal: args.signal
  })
  const [fileDiscovery, storedIds, sqliteCandidates, sqliteScopeCandidates, opencode2] =
    await Promise.all([
      legacyDiscovery,
      legacyDiscovery.then((legacy) => storedLegacySessionIds(args.dbPaths, legacy, args.signal)),
      skipRecent ? [] : listSqlite(),
      walksScope ? listSqlite(args.scopePaths) : undefined,
      args.opencode2Discovery
    ])

  const sqliteFiles = sqliteCandidates.map((c) => c.file)
  const sqliteScopeFiles = sqliteScopeCandidates?.map((c) => c.file)
  const sqliteSessionIds = new Set(storedIds)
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
    selectedFiles: [
      ...withoutSqliteDuplicates(fileDiscovery.selectedFiles ?? []),
      ...sqliteFiles.filter((file) =>
        isSelectedSessionFile(args.selectedSessionId, 'opencode', file.path)
      )
    ],
    ...(scopeFiles ? { scopeFiles } : {})
  }
}
