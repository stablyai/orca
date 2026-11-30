import { basename, dirname, extname, join } from 'node:path'
import type { AiVaultScanIssue } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { resolveOpenCodeStorageDirectory } from '../../../opencode/accounts/opencode-data-directory'
import {
  listOpenCodeDatabases,
  listOpenCodeDatabasesInDirectory
} from '../../../opencode-usage/opencode-database-discovery'
import { recordSessionScanIssue, scanIssueTextFromError } from '../../parsing/session-scan-issues'
import { discoverOpenCodeSessions } from './sqlite/session-scanner-opencode-sqlite-discovery'
import { listOpenCode2SqliteSessionsViaWorker } from './reader-transport/session-scanner-opencode-sqlite-worker-spawn'
import { listedOpenCode2SessionsById } from '../opencode2/session-scanner-opencode2-sqlite-list'
import { isOpenCodeV2DatabaseName } from '../../../../shared/agent-session/lifecycle/provider-handles/opencode-database-name'
import { splitOpenCodeSqliteCandidate } from '../../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import type {
  AiVaultScanOptions,
  FileWithMtime,
  SessionFileDiscovery
} from '../../session-scanner-types'
import { scopeWalksAgentFiles } from '../../scope/session-scope-cwd'

type OpenCodeSource = {
  storageDir: string
  dbPaths: () => Promise<readonly string[]>
}

export function opencodeDiscoveries(
  options: AiVaultScanOptions,
  wslHomeDirs: readonly string[],
  limit: number,
  issues: AiVaultScanIssue[]
): Promise<SessionFileDiscovery>[] {
  return opencodeSources(options, wslHomeDirs, issues).flatMap((source) => {
    const { storageDir } = source
    // One opencode.db#session key can be emitted by both scanners; v2 keeps it (#52576).
    const discovered = source
      .dbPaths()
      .then((dbPaths) =>
        discoverDistinctOpenCodeSessions(storageDir, dbPaths, limit, issues, options)
      )
    return [discovered.then((found) => found.opencode), discovered.then((found) => found.opencode2)]
  })
}

export function omitOpenCodeSessionsClaimedByOpenCode2(
  opencode: SessionFileDiscovery,
  opencode2: SessionFileDiscovery
): SessionFileDiscovery {
  const claimedPaths = new Set<string>()
  const claimedIds = new Set<string>()
  for (const file of [...opencode2.files, ...(opencode2.scopeFiles ?? [])]) {
    claimedPaths.add(file.path)
    const parsed = splitOpenCodeSqliteCandidate(file.path, 'opencode2')
    if (parsed) {
      claimedIds.add(parsed.sessionId)
    }
  }
  if (claimedPaths.size === 0) {
    return opencode
  }
  const keep = (file: FileWithMtime): boolean =>
    !claimedPaths.has(file.path) && !claimedLegacyJson(file.path, claimedIds)
  const files = opencode.files.filter(keep)
  const scopeFiles = opencode.scopeFiles?.filter(keep)
  const unchanged =
    files.length === opencode.files.length &&
    (scopeFiles === undefined || scopeFiles.length === opencode.scopeFiles?.length)
  if (unchanged) {
    return opencode
  }
  return { ...opencode, files, ...(scopeFiles ? { scopeFiles } : {}) }
}

function claimedLegacyJson(filePath: string, claimedIds: ReadonlySet<string>): boolean {
  const extension = extname(filePath)
  return extension.toLowerCase() === '.json' && claimedIds.has(basename(filePath, extension))
}

async function discoverDistinctOpenCodeSessions(
  storageDir: string,
  dbPaths: readonly string[],
  limit: number,
  issues: AiVaultScanIssue[],
  options: AiVaultScanOptions
): Promise<{ opencode: SessionFileDiscovery; opencode2: SessionFileDiscovery }> {
  const [opencode, listedOpenCode2] = await Promise.all([
    discoverOpenCodeSessions({
      storageDir,
      dbPaths: dbPaths.filter((path) => !isOpenCodeV2DatabaseName(basename(path))),
      limitPerAgent: limit,
      issues,
      scopePaths: options.scopePaths,
      statCache: options.statCache,
      signal: options.signal
    }),
    // Current releases share opencode.db with v1; the worker checks for v2 tables.
    discoverOpenCode2Sessions(storageDir, dbPaths, limit, issues, options)
  ])
  const opencode2 = includeSharedOpenCode2SessionsOutsideWindow(opencode, listedOpenCode2, dbPaths)
  return { opencode: omitOpenCodeSessionsClaimedByOpenCode2(opencode, opencode2), opencode2 }
}

/** A shared id inside only the v1 window still belongs to OpenCode 2, matching an unlimited sweep. */
export function includeSharedOpenCode2SessionsOutsideWindow(
  opencode: SessionFileDiscovery,
  opencode2: SessionFileDiscovery,
  dbPaths: readonly string[]
): SessionFileDiscovery {
  const files = includeSharedFiles(opencode.files, opencode2.files, dbPaths)
  const scopeFiles =
    opencode.scopeFiles === undefined || opencode.scopeFiles.length === 0
      ? undefined
      : includeSharedFiles(opencode.scopeFiles, opencode2.scopeFiles ?? [], dbPaths)
  if (files === undefined && scopeFiles === undefined) {
    return opencode2
  }
  const nextScopeFiles = scopeFiles ?? opencode2.scopeFiles
  return {
    ...opencode2,
    files: files ?? opencode2.files,
    ...(nextScopeFiles !== undefined ? { scopeFiles: nextScopeFiles } : {})
  }
}

function includeSharedFiles(
  opencodeFiles: readonly FileWithMtime[],
  opencode2Files: readonly FileWithMtime[],
  dbPaths: readonly string[]
): FileWithMtime[] | undefined {
  const claimed = new Set<string>()
  for (const file of opencode2Files) {
    const parsed = splitOpenCodeSqliteCandidate(file.path, 'opencode2')
    if (parsed) {
      claimed.add(`${parsed.dbPath}\0${parsed.sessionId}`)
    }
  }
  const missingByDatabase = new Map<string, Set<string>>()
  for (const file of opencodeFiles) {
    const parsed = splitOpenCodeSqliteCandidate(file.path, 'opencode')
    if (!parsed || !dbPaths.includes(parsed.dbPath)) {
      continue
    }
    const key = `${parsed.dbPath}\0${parsed.sessionId}`
    if (claimed.has(key)) {
      continue
    }
    let ids = missingByDatabase.get(parsed.dbPath)
    if (!ids) {
      ids = new Set<string>()
      missingByDatabase.set(parsed.dbPath, ids)
    }
    ids.add(parsed.sessionId)
  }
  const extras: FileWithMtime[] = []
  for (const [dbPath, ids] of missingByDatabase) {
    extras.push(...listedOpenCode2SessionsById(dbPath, [...ids]))
  }
  return extras.length === 0
    ? undefined
    : [...opencode2Files, ...extras].sort((left, right) => right.mtimeMs - left.mtimeMs)
}

function opencodeSources(
  options: AiVaultScanOptions,
  wslHomeDirs: readonly string[],
  issues: AiVaultScanIssue[]
): OpenCodeSource[] {
  const onRefusal = (path: string, error: WslTranscriptFsError): void => {
    recordSessionScanIssue(issues, { agent: 'opencode', path, ...scanIssueTextFromError(error) })
  }
  const dataDirectorySource = (dataDirectory: string): OpenCodeSource => ({
    storageDir: join(dataDirectory, 'storage'),
    dbPaths: async () =>
      options.opencodeDbPaths
        ? []
        : listOpenCodeDatabasesInDirectory(dataDirectory, onRefusal, options.signal)
  })
  const storageDir = options.opencodeStorageDir ?? resolveOpenCodeStorageDirectory()
  const primary: OpenCodeSource = {
    storageDir,
    dbPaths: async () => {
      if (options.opencodeDbPaths) {
        return options.opencodeDbPaths
      }
      // Custom storage roots still place SQLite databases in the parent data directory.
      return options.opencodeStorageDir
        ? listOpenCodeDatabasesInDirectory(dirname(storageDir), onRefusal, options.signal)
        : listOpenCodeDatabases(onRefusal, undefined, options.signal)
    }
  }
  // Orca-managed accounts relocate XDG_DATA_HOME, so their stores are invisible to the default lookup.
  const accountDataDirs = (options.opencodeAccountDataDirs ?? []).filter(
    (dataDirectory) => dataDirectory !== dirname(storageDir)
  )
  return [
    primary,
    ...[...new Set(accountDataDirs)].map(dataDirectorySource),
    ...wslHomeDirs.map((homeDir) =>
      dataDirectorySource(join(homeDir, '.local', 'share', 'opencode'))
    )
  ]
}

async function discoverOpenCode2Sessions(
  storageDir: string,
  dbPaths: readonly string[],
  limit: number,
  issues: AiVaultScanIssue[],
  options: AiVaultScanOptions
): Promise<SessionFileDiscovery> {
  const list = (scopePaths?: readonly string[]) =>
    listOpenCode2SqliteSessionsViaWorker({
      dbPaths,
      limit,
      issues,
      scopePaths,
      signal: options.signal
    }).then((candidates) => candidates.map((candidate) => candidate.file))
  const [files, scopeFiles] = await Promise.all([
    list(),
    scopeWalksAgentFiles('opencode2', options.scopePaths) ? list(options.scopePaths) : undefined
  ])
  return {
    agent: 'opencode2' as const,
    rootDir: storageDir,
    files,
    ...(scopeFiles ? { scopeFiles } : {})
  }
}
