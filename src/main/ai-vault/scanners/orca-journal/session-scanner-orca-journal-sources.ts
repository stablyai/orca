import { access, constants } from 'node:fs/promises'
import { AsyncLocalStorage } from 'node:async_hooks'
import { basename, dirname } from 'node:path'
import {
  aiVaultHistoryAgents,
  isAiVaultSessionResumableContent,
  isBuiltInAiVaultAgent,
  type AiVaultSession,
  type AiVaultAgent,
  type AiVaultScanIssue
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { createAiVaultScopeCwdMatcher } from '../../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import { aiVaultWorkspaceOwnerMatchesId } from '../../../../shared/ai-vault/session-display/ai-vault-workspace-scope-filter'
import { buildOrcaJournalSessionPath } from '../../../../shared/ai-vault/session-display/orca-journal-session-path'
import type {
  AiVaultScanOptions,
  FileWithMtime,
  SessionFileDiscovery
} from '../../session-scanner-types'
import { scopeOnlyScan } from '../../scope/session-scope-cwd'
import { isMissingTranscriptPathError } from '../../discovery/session-path-absence'
import {
  getSessionParseCacheEntry,
  storeSessionParseCacheEntry
} from '../../parse-cache/session-parse-cache-store'
import { recordSessionScanIssue, scanIssueTextFromError } from '../../parsing/session-scan-issues'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import type { OrcaJournalDiscoveryRow } from './orca-journal-sqlite-protocol'
import {
  nativePathsCoverSession,
  nativeSearchableCoverage
} from './session-scanner-orca-journal-coverage'
import { parseOrcaJournalSession } from './session-scanner-orca-journal-parser'
import { discoverOrcaJournalRowsViaWorker } from './session-scanner-orca-journal-worker'
import { archivedClaudeJournalSessions } from '../claude/session-scanner-claude-archive'

// Embedded ACP sessions for these providers do not write searchable external transcript files.
const JOURNAL_PRIMARY_AGENTS = new Set<AiVaultAgent>(['devin', 'cursor'])

export type PreparedOrcaJournalDiscovery =
  | {
      status: 'ready'
      dbPath: string
      rootDir: string
      rows: OrcaJournalDiscoveryRow[]
      dbIssues: AiVaultScanIssue[]
    }
  | {
      status: 'access-failed'
      dbPath: string
      rootDir: string
      issue: AiVaultScanIssue
    }

// Unlimited scans parse files during discovery. Share the same journal snapshot with both paths.
const claudeJournalScan = new AsyncLocalStorage<{
  prepared?: Promise<PreparedOrcaJournalDiscovery | null>
  byNativeId?: Map<string, OrcaJournalDiscoveryRow>
  options: AiVaultScanOptions
}>()

export function withClaudeJournalScan<T>(
  options: AiVaultScanOptions,
  run: () => Promise<T>
): Promise<T> {
  return claudeJournalScan.run({ options }, run)
}

export async function recoverClaudeJournalTurns(
  session: AiVaultSession,
  platform: NodeJS.Platform
): Promise<AiVaultSession> {
  const scan = claudeJournalScan.getStore()
  if (!scan?.prepared || basename(session.filePath) !== `${session.sessionId}.jsonl`) {
    return session
  }
  const prepared = await scan.prepared
  if (prepared?.status !== 'ready') {
    return session
  }
  if (!scan.byNativeId) {
    scan.byNativeId = new Map()
    for (const row of prepared.rows) {
      if (row.agent === 'claude' && row.nativeId) {
        scan.byNativeId.set(row.nativeId, row)
      }
    }
  }
  const row = scan.byNativeId.get(session.sessionId)
  if (!row) {
    return session
  }
  const saved = await savedJournalSession(prepared.dbPath, row, platform, scan.options)
  if (
    !saved ||
    saved.agent !== 'claude' ||
    saved.sessionId !== session.sessionId ||
    !isAiVaultSessionResumableContent(saved)
  ) {
    return session
  }
  return {
    ...saved,
    ...(session.titleKind === 'named'
      ? { title: session.title, titleKind: session.titleKind }
      : {}),
    cwd: saved.cwd ?? session.cwd,
    // Child transcripts are located relative to the native parent file.
    ...(session.subagentTranscriptCount ? { filePath: session.filePath, id: session.id } : {}),
    subagentTranscriptCount: session.subagentTranscriptCount,
    queuedMessageCount: session.queuedMessageCount
  }
}

/** Shares the parse cache row a journal-only chat uses, so unchanged chats are not read again each scan. */
async function savedJournalSession(
  dbPath: string,
  row: OrcaJournalDiscoveryRow,
  platform: NodeJS.Platform,
  options: AiVaultScanOptions
): Promise<AiVaultSession | null> {
  const key = buildOrcaJournalSessionPath(dbPath, row.sessionId)
  const cached = getSessionParseCacheEntry(key)
  if (
    cached?.platform === platform &&
    cached.mtimeMs === row.mtimeMs &&
    cached.sizeBytes === row.lastSequence
  ) {
    return cached.session
  }
  const session = await parseOrcaJournalSession({
    dbPath,
    orcaSessionId: row.sessionId,
    platform,
    signal: options.signal,
    folderWorkspacePathsById: options.folderWorkspacePathsById,
    taskFolderRootsByWorkspaceId: options.taskFolderRootsByWorkspaceId
  })
  storeSessionParseCacheEntry(key, {
    agent: row.agent,
    mtimeMs: row.mtimeMs,
    sizeBytes: row.lastSequence,
    platform,
    session,
    resume: null
  })
  return session
}

/** Read local journal metadata once so native slot discovery and journal filtering share it. */
export function prepareOrcaJournalDiscovery(options: AiVaultScanOptions) {
  const scan = claudeJournalScan.getStore()
  const prepared = readOrcaJournalDiscovery(options)
  if (scan) {
    scan.prepared = prepared
  }
  return prepared
}

async function readOrcaJournalDiscovery(
  options: AiVaultScanOptions
): Promise<PreparedOrcaJournalDiscovery | null> {
  const dbPath = options.orcaJournalDbPath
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
  const rows = await discoverOrcaJournalRowsViaWorker({
    dbPath,
    folderWorkspacePathsById: options.folderWorkspacePathsById,
    taskFolderRootsByWorkspaceId: options.taskFolderRootsByWorkspaceId,
    issues: dbIssues,
    signal: options.signal
  })
  return { status: 'ready', dbPath, rootDir, rows, dbIssues }
}

/** Discover local journal-backed chats lacking a searchable native transcript, without reading bodies. */
export async function orcaJournalDiscoveries(
  options: AiVaultScanOptions,
  limitPerAgent: number,
  issues: AiVaultScanIssue[],
  nativeDiscoveries: readonly SessionFileDiscovery[],
  // Files an Unlimited scan streamed out of discovery instead of listing.
  streamedPaths?: ReadonlyMap<AiVaultAgent, readonly string[]>,
  prepared?: PreparedOrcaJournalDiscovery | null,
  excludeArchivedClaude?: boolean
): Promise<SessionFileDiscovery[]> {
  const resolved = prepared === undefined ? await prepareOrcaJournalDiscovery(options) : prepared
  if (!resolved) {
    return []
  }
  const { dbPath, rootDir } = resolved
  const sqliteContainer = { path: dbPath, fullyEnumerated: false }
  if (resolved.status === 'access-failed') {
    recordSessionScanIssue(issues, resolved.issue)
    return [{ agent: 'devin', rootDir, orcaJournal: true, sqliteContainer, files: [] }]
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
  const scopeOwner =
    scopeOnly && options.scopeWorkspaceId
      ? { worktreeId: options.scopeWorkspaceId, priorWorktreeIds: options.scopeWorkspacePriorIds }
      : null
  const ownedSessionKeys =
    scopeOnly && options.scopeOwnedSessionKeys?.length
      ? new Set(options.scopeOwnedSessionKeys)
      : null
  const placedSessionKeys =
    scopeOnly && options.scopePlacedSessionKeys?.length
      ? new Set(options.scopePlacedSessionKeys)
      : null
  const hasRowKey = (keys: ReadonlySet<string> | null, row: OrcaJournalDiscoveryRow): boolean =>
    keys !== null &&
    (keys.has(`${row.agent}\0${row.sessionId}`) ||
      (row.nativeId !== null && keys.has(`${row.agent}\0${row.nativeId}`)))
  const uncoveredRows = rawRows.filter((row) => {
    const isPlaced = hasRowKey(placedSessionKeys, row)
    const isOwned = isPlaced || hasRowKey(ownedSessionKeys, row)
    const matchesScope = inScope ? inScope(row.cwd, dbPath) : false
    if (scopeOnly && !matchesScope && !isPlaced) {
      return false
    }
    if (scopeOwner && !isOwned) {
      if (row.workspaceId) {
        if (!aiVaultWorkspaceOwnerMatchesId(scopeOwner, row.workspaceId)) {
          return false
        }
      } else if (options.scopeWorkspaceSharesPath) {
        return false
      }
    }
    const primary = JOURNAL_PRIMARY_AGENTS.has(row.agent) || !isBuiltInAiVaultAgent(row.agent)
    const historyAgents = aiVaultHistoryAgents(row.agent)
    const exhausted = historyAgents.every((agent) => exhaustiveByAgent.get(agent) ?? true)
    const cappedNativeId = !primary && !exhausted && !matchesScope ? row.nativeId : null
    if (
      cappedNativeId &&
      (row.agent !== 'antigravity' ||
        antigravityConversationIdSets.some((ids) => ids.has(cappedNativeId)))
    ) {
      return false
    }
    return !historyAgents.some((agent) =>
      nativePathsCoverSession(indexByAgent.get(agent), row.nativeId)
    )
  })

  const rows = excludeArchivedClaude
    ? await withoutArchivedClaudeRows(uncoveredRows, nativeDiscoveries, options.signal)
    : uncoveredRows

  const byAgent = new Map<AiVaultAgent, OrcaJournalDiscoveryRow[]>()
  for (const row of rows) {
    const list = byAgent.get(row.agent) ?? []
    list.push(row)
    byAgent.set(row.agent, list)
  }
  const toFile = (row: OrcaJournalDiscoveryRow): FileWithMtime => ({
    path: buildOrcaJournalSessionPath(dbPath, row.sessionId),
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
            .filter((row) => inScope(row.cwd, dbPath) || hasRowKey(placedSessionKeys, row))
            .map(toFile)
        : undefined
    discoveries.push({
      agent,
      rootDir,
      orcaJournal: true,
      sqliteContainer,
      files,
      ...(scopeFiles && scopeFiles.length > 0 ? { scopeFiles } : {})
    })
  }
  if (discoveries.length === 0) {
    discoveries.push({ agent: 'devin', rootDir, orcaJournal: true, sqliteContainer, files: [] })
  }
  return discoveries
}

/** The native walk already named every archived session; a scope-only scan, which walks none, checks each row's own buckets. */
async function withoutArchivedClaudeRows(
  rows: OrcaJournalDiscoveryRow[],
  nativeDiscoveries: readonly SessionFileDiscovery[],
  signal?: AbortSignal
): Promise<OrcaJournalDiscoveryRow[]> {
  const claude = nativeDiscoveries.filter(({ agent }) => agent === 'claude')
  const archived =
    claude.find(({ archivedSessionIds }) => archivedSessionIds)?.archivedSessionIds ??
    (await archivedClaudeJournalSessions(
      rows.filter(({ agent }) => agent === 'claude'),
      claude.map(({ rootDir }) => rootDir),
      signal
    ))
  return rows.filter(
    ({ agent, nativeId }) => agent !== 'claude' || nativeId === null || !archived.has(nativeId)
  )
}
