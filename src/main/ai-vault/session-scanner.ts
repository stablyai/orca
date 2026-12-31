import type {
  AiVaultListResult,
  AiVaultScanIssue,
  AiVaultSession
} from '../../shared/ai-vault/contracts/ai-vault-types'
import { withClaudeJournalScan } from './scanners/orca-journal/session-scanner-orca-journal-sources'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { withSpan } from '../observability/tracer'
import { sortSessionsByRecency } from './parsing/session-scanner-accumulator'
import { dedupeScannedSessions } from './parsing/session-root-dedup'
import { withAntigravityWorkspaceScan } from './scanners/antigravity/antigravity-workspace-scan'
import { sessionCandidatesFromDiscoveries } from './discovery/session-scanner-candidates'
import { parseSessionCandidates } from './parsing/session-scanner-candidate-parse'
import { createSessionParseStats } from './parse-cache/session-scanner-parse-cache'
import { withSessionParseCacheTrace } from './parse-cache/session-parse-cache-trace'
import { recordSessionScanIssue } from './parsing/session-scan-issues'
import {
  aiVaultScanWorkload,
  noteAiVaultScanReading
} from './scan-lifecycle/ai-vault-scan-progress'
import { yieldScanInventory } from './scope/session-scanner-scope-inventory'
import { prepareScopeScan, scanInScopeSessions } from './scope/session-scanner-scope-walk'
import { discoverAiVaultSessionSources } from './discovery/session-scanner-source-discovery'
import { withAntigravityArtifactPaths } from './scanners/antigravity/antigravity-session-artifacts'
import {
  cursorChatMetaRefusals,
  withCursorChatMetaScan
} from './scanners/cursor/session-scanner-cursor-chat-meta'
import type { AiVaultScanOptions, SessionFileChoice } from './session-scanner-types'
import type { AntigravityWorkspaceResolver } from './scanners/antigravity/session-scanner-antigravity-history'
import { UnlimitedSessionIndex } from './scan-paging/unlimited-session-index'
import {
  sessionParseCacheLostWrites,
  withSessionParseCacheDatabase
} from './parse-cache/session-parse-cache-persistence'
import { completeUnlimitedSessionIndex } from './scan-paging/unlimited-session-scan'

import { scopeOnlyScan } from './scope/session-scope-cwd'
import {
  createAiVaultScanCancelledError,
  throwIfAiVaultScanCancelled
} from './scan-lifecycle/ai-vault-scan-cancellation'
import { DEFAULT_AI_VAULT_SCAN_LIMIT } from '../../shared/ai-vault/scanning/ai-vault-session-depth'
import { withDevinSessionsDbScan } from './scanners/devin/session-scanner-devin-db'
import { withOpenCodeSqliteScanScope } from './scanners/opencode/sqlite/session-scanner-opencode-sqlite-scan-scope'

const SESSION_PARSE_CANDIDATE_MULTIPLIER = 2

export type AiVaultPagedScan = {
  result: AiVaultListResult
  // Unlimited lists arrive page by page; `result.sessions` is then empty.
  pages?: (pageSize: number) => AsyncGenerator<AiVaultSession[]>
  unconfirmed?: true
}

/** Return recency-capped sessions plus recovered in-scope sessions (only those for scopeOnly), deduplicated and sorted. */
export async function scanAiVaultSessions(
  options: AiVaultScanOptions = {}
): Promise<AiVaultListResult> {
  return (await withOpenCodeSqliteScanScope(() => scanAiVaultSessionStores(options, false))).result
}

type Complete<T> = { [K in keyof Required<T>]: T[K] }

export function copyAiVaultScanOptions(
  options: AiVaultScanOptions,
  signal: AbortSignal | undefined,
  onSessionFound: ((session: AiVaultSession) => void) | undefined
): Complete<AiVaultScanOptions> {
  return {
    claudeProjectsDir: options.claudeProjectsDir,
    claudeProfileProjectsDirs: options.claudeProfileProjectsDirs,
    codebuddyProjectsDir: options.codebuddyProjectsDir,
    qoderProjectsDir: options.qoderProjectsDir,
    codexSessionsDir: options.codexSessionsDir,
    additionalCodexSessionsDirs: options.additionalCodexSessionsDirs,
    defaultCodexHomeDir: options.defaultCodexHomeDir,
    wslHomeDirs: options.wslHomeDirs,
    wslOpenCodeReaders: options.wslOpenCodeReaders,
    geminiSessionsDir: options.geminiSessionsDir,
    antigravityBrainDir: options.antigravityBrainDir,
    antigravityAppHome: options.antigravityAppHome,
    antigravityChatBrainDir: options.antigravityChatBrainDir,
    antigravitySessionSlotsDirs: options.antigravitySessionSlotsDirs,
    includeAntigravityIdeSessions: options.includeAntigravityIdeSessions,
    includeArchived: options.includeArchived,
    includeArchivedCodex: options.includeArchivedCodex,
    copilotSessionsDir: options.copilotSessionsDir,
    cursorProjectsDir: options.cursorProjectsDir,
    cursorWorkspaceStorageDir: options.cursorWorkspaceStorageDir,
    cursorAcpSessions: options.cursorAcpSessions,
    opencodeStorageDir: options.opencodeStorageDir,
    opencodeDbPaths: options.opencodeDbPaths,
    opencodeAccountDataDirs: options.opencodeAccountDataDirs,
    zcodeDbPath: options.zcodeDbPath,
    grokSessionsDir: options.grokSessionsDir,
    devinTranscriptsDir: options.devinTranscriptsDir,
    devinAccountCliDirs: options.devinAccountCliDirs,
    hermesHome: options.hermesHome,
    rovoSessionsDir: options.rovoSessionsDir,
    openclawStateDir: options.openclawStateDir,
    openclawLegacyStateDir: options.openclawLegacyStateDir,
    piSessionsDir: options.piSessionsDir,
    ompSessionsDir: options.ompSessionsDir,
    primeAgentSessionsDir: options.primeAgentSessionsDir,
    droidSessionsDir: options.droidSessionsDir,
    droidProjectsDir: options.droidProjectsDir,
    clineSessionsDir: options.clineSessionsDir,
    kimiSessionsDir: options.kimiSessionsDir,
    museSessionsDir: options.museSessionsDir,
    museAccountSessionsDirs: options.museAccountSessionsDirs,
    jcodeSessionsDir: options.jcodeSessionsDir,
    kiroSessionsDir: options.kiroSessionsDir,
    kiroV3SessionsDir: options.kiroV3SessionsDir,
    dshSessionsDir: options.dshSessionsDir,
    orcaJournalDbPath: options.orcaJournalDbPath,
    folderWorkspacePathsById: options.folderWorkspacePathsById,
    taskFolderRootsByWorkspaceId: options.taskFolderRootsByWorkspaceId,
    limit: options.limit,
    unlimited: options.unlimited,
    limitPerAgent: options.limitPerAgent,
    scopePaths: options.scopePaths,
    scopeOnly: options.scopeOnly,
    platform: options.platform,
    executionHostId: options.executionHostId,
    statCache: options.statCache,
    onSessionFound,
    signal
  }
}

/** Scanner child form: an Unlimited list is kept as a small sorted index and read back in pages. */
export async function scanAiVaultSessionsPaged(
  options: AiVaultScanOptions
): Promise<AiVaultPagedScan> {
  const scan = await withOpenCodeSqliteScanScope(() => scanAiVaultSessionStores(options, true))
  if (!scan.unconfirmed) {
    return scan
  }
  // Rows reload from the database; with a write lost, only the whole list is trustworthy. A derived
  // signal keeps cancellation but leaves the finished progress tally alone instead of counting twice.
  const nextOptions = options.signal
    ? copyAiVaultScanOptions(options, AbortSignal.any([options.signal]), options.onSessionFound)
    : options
  return withOpenCodeSqliteScanScope(() => scanAiVaultSessionStores(nextOptions, false))
}

async function scanAiVaultSessionStores(
  options: AiVaultScanOptions,
  paged: boolean
): Promise<AiVaultPagedScan> {
  return withClaudeJournalScan(options, () => scanSessionStores(options, paged))
}

async function scanSessionStores(
  options: AiVaultScanOptions,
  paged: boolean
): Promise<AiVaultPagedScan> {
  // Keep Cursor metadata scoped across discovery and parsing to read the chats tree only once.
  return withSpan('aiVault.scan', (span) =>
    withDevinSessionsDbScan(() =>
      withCursorChatMetaScan(options, () =>
        withSessionParseCacheTrace('scan', async () => {
          const limit = options.unlimited
            ? Number.POSITIVE_INFINITY
            : clampPositiveInteger(options.limit, DEFAULT_AI_VAULT_SCAN_LIMIT)
          const limitPerAgent = options.unlimited
            ? Number.POSITIVE_INFINITY
            : clampPositiveInteger(
                options.limitPerAgent,
                limit * SESSION_PARSE_CANDIDATE_MULTIPLIER
              )
          const platform = options.platform ?? process.platform
          const executionHostId = options.executionHostId ?? LOCAL_EXECUTION_HOST_ID
          const issues: AiVaultScanIssue[] = []
          const parseStats = createSessionParseStats()
          throwIfAiVaultScanCancelled(options.signal)
          const workload = aiVaultScanWorkload(options.signal)
          const parseUnlimited = async (
            candidates: SessionFileChoice[],
            antigravityWorkspaceResolver?: AntigravityWorkspaceResolver,
            onSessionFound = options.onSessionFound
          ): Promise<AiVaultSession[]> => {
            for (const [index, candidate] of candidates.entries()) {
              await yieldScanInventory(index, options.signal)
              workload?.register(candidate, 'global')
            }
            return parseSessionCandidates({
              candidates,
              limit,
              platform,
              executionHostId,
              issues,
              parseStats,
              signal: options.signal,
              antigravityWorkspaceResolver,
              keepUnlisted: true,
              settled: (candidate, parsed) => workload?.settle(candidate, 'global', parsed),
              onSessionFound
            })
          }
          // Rows reload from the cache database, so paging needs it open; without it, keep today's whole list.
          const unlimitedIndex =
            paged &&
            options.unlimited &&
            !scopeOnlyScan(options) &&
            withSessionParseCacheDatabase(() => true, false)
              ? new UnlimitedSessionIndex(
                  async (batch) =>
                    parseUnlimited(await sessionCandidatesFromDiscoveries(batch, options)),
                  Boolean(options.orcaJournalDbPath)
                )
              : undefined
          // The index stops pinning invalidations on any failure; a returned list disposes it after paging.
          const disposeIndexOnFailure = (error: unknown): never => {
            unlimitedIndex?.dispose()
            throw error
          }
          const lostWritesAtStart = sessionParseCacheLostWrites()
          const discoveries = await discoverAiVaultSessionSources({
            options,
            limitPerAgent,
            issues,
            unlimitedIndex,
            excludeArchivedClaude: options.includeArchived !== true
          }).catch(disposeIndexOnFailure)
          if (options.signal?.aborted) {
            disposeIndexOnFailure(createAiVaultScanCancelledError())
          }
          return withAntigravityWorkspaceScan(
            {
              discoveries,
              signal: options.signal,
              onIssue: (issue) => recordSessionScanIssue(issues, issue)
            },
            async ({ resolver: antigravityWorkspaceResolver, sawPreparingReader }) => {
              const scopeOnly = scopeOnlyScan(options)
              const emitSession = options.onSessionFound
                ? (session: AiVaultSession): void => {
                    const enriched =
                      session.agent === 'antigravity'
                        ? (withAntigravityArtifactPaths([session], discoveries)[0] ?? session)
                        : session
                    options.onSessionFound?.(enriched)
                  }
                : undefined
              const finishUnlimitedIndex = async (
                index: UnlimitedSessionIndex
              ): Promise<AiVaultPagedScan> => {
                const confirmed = await completeUnlimitedSessionIndex({
                  index,
                  discoveries,
                  options,
                  lostWritesAtStart,
                  parse: (candidates) =>
                    parseUnlimited(candidates, antigravityWorkspaceResolver, emitSession),
                  scanScope: async (alreadyParsedFilePaths) =>
                    scanInScopeSessions({
                      prepared: await prepareScopeScan({ discoveries, options, limit }),
                      discoveries,
                      options,
                      limit,
                      alreadyParsedFilePaths,
                      platform,
                      executionHostId,
                      issues,
                      parseStats,
                      antigravityWorkspaceResolver,
                      onSessionFound: emitSession
                    })
                })
                if (!confirmed) {
                  index.dispose()
                  return { result: { sessions: [], issues: [], scannedAt: '' }, unconfirmed: true }
                }
                recordCursorChatMetaRefusals(issues)
                span.setAttribute('candidates', index.size)
                return {
                  result: {
                    sessions: [],
                    issues: issues.map((issue) => ({ executionHostId, ...issue })),
                    ...(sawPreparingReader() ? { wslReaderPreparing: true as const } : {}),
                    scannedAt: new Date().toISOString()
                  },
                  pages: (pageSize) => index.pages(pageSize, discoveries, options.signal)
                }
              }
              if (unlimitedIndex) {
                noteAiVaultScanReading(options.signal)
                return finishUnlimitedIndex(unlimitedIndex)
              }
              // Scope-only skips the global recency pass; bucket and scope-walk passes cover every agent.
              const candidates = scopeOnly
                ? []
                : await sessionCandidatesFromDiscoveries(discoveries, options)
              const parseCandidates = scopeOnly
                ? []
                : candidates.slice(0, limit * SESSION_PARSE_CANDIDATE_MULTIPLIER)

              if (workload && parseCandidates.length > 0) {
                for (const [index, candidate] of parseCandidates.entries()) {
                  await yieldScanInventory(index, options.signal)
                  workload.register(candidate, 'global')
                }
              }
              const preparedScope = await prepareScopeScan({ discoveries, options, limit })
              const walkCandidateCount = preparedScope.walkCandidates.length
              throwIfAiVaultScanCancelled(options.signal)
              noteAiVaultScanReading(options.signal)

              let cappedSessions: AiVaultSession[] = []
              let alreadyParsedFilePaths: ReadonlySet<string> = new Set<string>()
              if (!scopeOnly) {
                const parsedSessions = await parseSessionCandidates({
                  candidates: parseCandidates,
                  limit,
                  platform,
                  executionHostId,
                  issues,
                  parseStats,
                  signal: options.signal,
                  antigravityWorkspaceResolver,
                  settled: (candidate, parsed) => workload?.settle(candidate, 'global', parsed),
                  onSessionFound: emitSession
                })
                const recentSessions = sortSessionsByRecency(dedupeScannedSessions(parsedSessions))
                cappedSessions = recentSessions.slice(0, limit)
                alreadyParsedFilePaths = new Set(cappedSessions.map((session) => session.filePath))
              }

              const scopeSessions = await scanInScopeSessions({
                prepared: preparedScope,
                discoveries,
                options,
                limit,
                alreadyParsedFilePaths,
                platform,
                executionHostId,
                issues,
                parseStats,
                antigravityWorkspaceResolver,
                onSessionFound: emitSession
              })
              // Scope discovery may parse nothing; check cancellation before returning a completed scan.
              throwIfAiVaultScanCancelled(options.signal)
              recordCursorChatMetaRefusals(issues)

              span.setAttribute('candidates', scopeOnly ? walkCandidateCount : candidates.length)
              span.setAttribute('reused', parseStats.reused)
              span.setAttribute('incremental', parseStats.incremental)
              span.setAttribute('fullParses', parseStats.fullParses)
              span.setAttribute('earlyStopped', parseStats.earlyStopped)
              span.setAttribute('bytesRead', parseStats.bytesRead)
              span.setAttribute('issues', issues.length)

              return {
                result: {
                  sessions: withAntigravityArtifactPaths(
                    mergeSessions(cappedSessions, scopeSessions),
                    discoveries
                  ),
                  issues: issues.map((issue) => ({ executionHostId, ...issue })),
                  ...(sawPreparingReader() ? { wslReaderPreparing: true as const } : {}),
                  scannedAt: new Date().toISOString()
                }
              }
            }
          ).catch(disposeIndexOnFailure)
        })
      )
    )
  )
}

function recordCursorChatMetaRefusals(issues: AiVaultScanIssue[]): void {
  for (const refusal of cursorChatMetaRefusals()) {
    // Report each refused chats root once across its Cursor transcripts.
    recordSessionScanIssue(issues, { agent: 'cursor', path: refusal.chatsRoot, ...refusal.text })
  }
}

// Merge scope recovery without applying the global recency cap again.
function mergeSessions(
  cappedSessions: AiVaultSession[],
  scopeSessions: AiVaultSession[]
): AiVaultSession[] {
  if (scopeSessions.length === 0) {
    return cappedSessions
  }
  const byId = new Map<string, AiVaultSession>()
  for (const session of cappedSessions) {
    byId.set(session.id, session)
  }
  for (const session of scopeSessions) {
    byId.set(session.id, session)
  }
  return sortSessionsByRecency(dedupeScannedSessions([...byId.values()]))
}

function clampPositiveInteger(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback
}
