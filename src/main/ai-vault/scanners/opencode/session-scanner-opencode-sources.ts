import { isSelectedSessionFile } from '../../session-scanner-selection'
import { dirname, join } from 'node:path'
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
import type { AiVaultScanOptions, SessionFileDiscovery } from '../../session-scanner-types'
import { scopeOnlyScan, scopeWalksAgentFiles } from '../../scope/session-scope-cwd'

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
    const paths = source.dbPaths()
    // Current releases share opencode.db with v1; the worker checks for v2 tables.
    const opencode2Discovery = paths.then((dbPaths) =>
      discoverOpenCode2Sessions(storageDir, dbPaths, limit, issues, options)
    )
    return [
      paths.then((dbPaths) =>
        discoverOpenCodeSessions({
          storageDir,
          dbPaths,
          opencode2Discovery,
          limitPerAgent: limit,
          issues,
          scopePaths: options.scopePaths,
          scopeOnly: options.scopeOnly,
          selectedSessionId: options.selectedSessionId,
          statCache: options.statCache,
          signal: options.signal
        })
      ),
      opencode2Discovery
    ]
  })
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
      selectedSessionId: options.selectedSessionId,
      signal: options.signal
    }).then((candidates) => candidates.map((candidate) => candidate.file))
  const [files, scopeFiles] = await Promise.all([
    scopeOnlyScan(options) ? [] : list(),
    scopeWalksAgentFiles('opencode2', options.scopePaths) ? list(options.scopePaths) : undefined
  ])
  return {
    agent: 'opencode2' as const,
    rootDir: storageDir,
    files,
    selectedFiles: files.filter((file) =>
      isSelectedSessionFile(options.selectedSessionId, 'opencode2', file.path)
    ),
    ...(scopeFiles ? { scopeFiles } : {})
  }
}
