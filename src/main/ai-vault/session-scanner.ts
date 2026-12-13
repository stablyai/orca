import type {
  AiVaultListResult,
  AiVaultScanIssue,
  AiVaultSession
} from '../../shared/ai-vault/contracts/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { withSpan } from '../observability/tracer'
import { sessionSortTime } from './parsing/session-scanner-accumulator'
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
import type { AiVaultScanOptions } from './session-scanner-types'

import { scopeOnlyScan } from './scope/session-scope-cwd'
import { throwIfAiVaultScanCancelled } from './scan-lifecycle/ai-vault-scan-cancellation'
import { DEFAULT_AI_VAULT_SCAN_LIMIT } from '../../shared/ai-vault/scanning/ai-vault-session-depth'
import { withDevinSessionsDbScan } from './scanners/devin/session-scanner-devin-db'
import { withOpenCodeSqliteScanScope } from './scanners/opencode/sqlite/session-scanner-opencode-sqlite-scan-scope'

const SESSION_PARSE_CANDIDATE_MULTIPLIER = 2

/** Return recency-capped sessions plus recovered in-scope sessions (only those for scopeOnly), deduplicated and sorted. */
export async function scanAiVaultSessions(
  options: AiVaultScanOptions = {}
): Promise<AiVaultListResult> {
  return withOpenCodeSqliteScanScope(() => scanAiVaultSessionStores(options))
}

async function scanAiVaultSessionStores(options: AiVaultScanOptions): Promise<AiVaultListResult> {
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
          const discoveries = await discoverAiVaultSessionSources({
            options,
            limitPerAgent,
            issues
          })
          throwIfAiVaultScanCancelled(options.signal)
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
              // Scope-only skips the global recency pass; bucket and scope-walk passes cover every agent.
              const candidates = scopeOnly
                ? []
                : await sessionCandidatesFromDiscoveries(discoveries, options)
              const parseCandidates = scopeOnly
                ? []
                : candidates.slice(0, limit * SESSION_PARSE_CANDIDATE_MULTIPLIER)

              const workload = aiVaultScanWorkload(options.signal)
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
                const recentSessions = dedupeScannedSessions(parsedSessions).sort(
                  (left, right) => sessionSortTime(right) - sessionSortTime(left)
                )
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
              for (const refusal of cursorChatMetaRefusals()) {
                // Report each refused chats root once across its Cursor transcripts.
                recordSessionScanIssue(issues, {
                  agent: 'cursor',
                  path: refusal.chatsRoot,
                  ...refusal.text
                })
              }

              span.setAttribute('candidates', scopeOnly ? walkCandidateCount : candidates.length)
              span.setAttribute('reused', parseStats.reused)
              span.setAttribute('incremental', parseStats.incremental)
              span.setAttribute('fullParses', parseStats.fullParses)
              span.setAttribute('earlyStopped', parseStats.earlyStopped)
              span.setAttribute('bytesRead', parseStats.bytesRead)
              span.setAttribute('issues', issues.length)

              return {
                sessions: withAntigravityArtifactPaths(
                  mergeSessions(cappedSessions, scopeSessions),
                  discoveries
                ),
                issues: issues.map((issue) => ({ executionHostId, ...issue })),
                ...(sawPreparingReader() ? { wslReaderPreparing: true as const } : {}),
                scannedAt: new Date().toISOString()
              }
            }
          )
        })
      )
    )
  )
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
  return dedupeScannedSessions([...byId.values()]).sort(
    (left, right) => sessionSortTime(right) - sessionSortTime(left)
  )
}

function clampPositiveInteger(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback
}
