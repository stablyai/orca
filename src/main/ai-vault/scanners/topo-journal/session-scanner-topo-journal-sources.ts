import { access, constants } from 'node:fs/promises'
import { dirname } from 'node:path'
import type {
  AiVaultAgent,
  AiVaultScanIssue
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { createAiVaultScopeCwdMatcher } from '../../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import { buildTopoJournalSessionPath } from '../../../../shared/ai-vault/session-display/topo-journal-session-path'
import type {
  AiVaultScanOptions,
  FileWithMtime,
  SessionFileDiscovery
} from '../../session-scanner-types'
import { scopeOnlyScan } from '../../scope/session-scope-cwd'
import { isMissingTranscriptPathError } from '../../discovery/session-path-absence'
import { recordSessionScanIssue, scanIssueTextFromError } from '../../parsing/session-scan-issues'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import type { TopoJournalDiscoveryRow } from './topo-journal-sqlite-protocol'
import {
  nativePathsCoverSession,
  nativeSearchableCoverage
} from './session-scanner-topo-journal-coverage'
import { discoverTopoJournalRowsViaWorker } from './session-scanner-topo-journal-worker'

// Embedded ACP sessions for these providers do not write searchable external transcript files.
const JOURNAL_PRIMARY_AGENTS = new Set<AiVaultAgent>(['devin', 'cursor'])

export type PreparedTopoJournalDiscovery =
  | {
      status: 'ready'
      dbPath: string
      rootDir: string
      rows: TopoJournalDiscoveryRow[]
      dbIssues: AiVaultScanIssue[]
    }
  | {
      status: 'access-failed'
      dbPath: string
      rootDir: string
      issue: AiVaultScanIssue
    }

/** Read local journal metadata once so native slot discovery and journal filtering share it. */
export async function prepareTopoJournalDiscovery(
  options: AiVaultScanOptions
): Promise<PreparedTopoJournalDiscovery | null> {
  const dbPath = options.topoJournalDbPath
  if (!dbPath) {
    return null
  }
  const rootDir = dirname(dbPath)
  try {
    await access(dbPath, constants.R_OK)
  } catch (error) {
    throwIfAiVaultScanCancelled(options.signal)
    if (!isMissingTranscriptPathError(error)) {
      return {
        status: 'access-failed',
        dbPath,
        rootDir,
        issue: {
          agent: 'devin',
          kind: 'scope',
          path: dbPath,
          ...scanIssueTextFromError(error)
        }
      }
    }
    return null
  }
  const dbIssues: AiVaultScanIssue[] = []
  const rows = await discoverTopoJournalRowsViaWorker({
    dbPath,
    folderWorkspacePathsById: options.folderWorkspacePathsById,
    issues: dbIssues,
    signal: options.signal
  })
  return { status: 'ready', dbPath, rootDir, rows, dbIssues }
}

/** Discover local journal-backed chats lacking a searchable native transcript, without reading bodies. */
export async function topoJournalDiscoveries(
  options: AiVaultScanOptions,
  limitPerAgent: number,
  issues: AiVaultScanIssue[],
  nativeDiscoveries: readonly SessionFileDiscovery[],
  // Files an Unlimited scan streamed out of discovery instead of listing.
  streamedPaths?: ReadonlyMap<AiVaultAgent, readonly string[]>,
  prepared?: PreparedTopoJournalDiscovery | null
): Promise<SessionFileDiscovery[]> {
  const resolved = prepared === undefined ? await prepareTopoJournalDiscovery(options) : prepared
  if (!resolved) {
    return []
  }
  const { dbPath, rootDir } = resolved
  const sqliteContainer = { path: dbPath, fullyEnumerated: false }
  if (resolved.status === 'access-failed') {
    recordSessionScanIssue(issues, resolved.issue)
    return [{ agent: 'devin', rootDir, topoJournal: true, sqliteContainer, files: [] }]
  }
  const { indexByAgent, exhaustiveByAgent } = nativeSearchableCoverage(
    nativeDiscoveries,
    limitPerAgent,
    streamedPaths
  )
  const scoped = (options.scopePaths?.length ?? 0) > 0
  const inScope = scoped ? createAiVaultScopeCwdMatcher(options.scopePaths ?? []) : null
  const scopeOnly = scopeOnlyScan(options)
  const { rows: rawRows, dbIssues } = resolved
  for (const issue of dbIssues) {
    recordSessionScanIssue(issues, issue)
  }
  const limited = Number.isFinite(limitPerAgent)
  sqliteContainer.fullyEnumerated =
    !scopeOnly && !limited && dbIssues.every((issue) => issue.kind === 'notice')
  // Per-chat slots write outside the brain roots but pre-slot chats wrote inside them, so a capped
  // walk proves nothing: only chats missing from every brain root are journal-only.
  const antigravityConversationIdSets = nativeDiscoveries.flatMap((discovery) =>
    discovery.antigravityConversationIds ? [discovery.antigravityConversationIds] : []
  )
  const rows = rawRows.filter((row) => {
    const matchesScope = inScope ? inScope(row.cwd, dbPath) : false
    if (scopeOnly && !matchesScope) {
      return false
    }
    const primary = JOURNAL_PRIMARY_AGENTS.has(row.agent)
    const exhausted = exhaustiveByAgent.get(row.agent) ?? true
    const cappedNativeId = !primary && !exhausted && !matchesScope ? row.nativeId : null
    if (
      cappedNativeId &&
      (row.agent !== 'antigravity' ||
        antigravityConversationIdSets.some((ids) => ids.has(cappedNativeId)))
    ) {
      return false
    }
    return !nativePathsCoverSession(indexByAgent.get(row.agent), row.nativeId)
  })

  const byAgent = new Map<AiVaultAgent, TopoJournalDiscoveryRow[]>()
  for (const row of rows) {
    const list = byAgent.get(row.agent) ?? []
    list.push(row)
    byAgent.set(row.agent, list)
  }
  const toFile = (row: TopoJournalDiscoveryRow): FileWithMtime => ({
    path: buildTopoJournalSessionPath(dbPath, row.sessionId),
    mtimeMs: row.mtimeMs,
    modifiedAt: new Date(row.mtimeMs).toISOString(),
    revision: row.lastSequence
  })
  const discoveries: SessionFileDiscovery[] = []
  for (const [agent, agentRows] of byAgent) {
    agentRows.sort((left, right) => right.mtimeMs - left.mtimeMs)
    const files = (limited ? agentRows.slice(0, limitPerAgent) : agentRows).map(toFile)
    const scopeFiles =
      limited && inScope
        ? agentRows
            .slice(limitPerAgent)
            .filter((row) => inScope(row.cwd, dbPath))
            .map(toFile)
        : undefined
    discoveries.push({
      agent,
      rootDir,
      topoJournal: true,
      sqliteContainer,
      files,
      ...(scopeFiles && scopeFiles.length > 0 ? { scopeFiles } : {})
    })
  }
  if (discoveries.length === 0) {
    discoveries.push({ agent: 'devin', rootDir, topoJournal: true, sqliteContainer, files: [] })
  }
  return discoveries
}
