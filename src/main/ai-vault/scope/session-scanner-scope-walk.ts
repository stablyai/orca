import { SCAN_ISSUE_LIMIT } from '../parsing/session-scan-issues'
import { createAiVaultScopeCwdMatcher } from '../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import type {
  AiVaultScanIssue,
  AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { throwIfAiVaultScanCancelled } from '../scan-lifecycle/ai-vault-scan-cancellation'
import {
  clearSessionScopeCwdKnowledge,
  pruneSessionScopeCwds
} from '../parse-cache/session-parse-cache-store'
import type { AntigravityWorkspaceResolver } from '../scanners/antigravity/session-scanner-antigravity-history'
import { parseSessionCandidates } from '../parsing/session-scanner-candidate-parse'
import { sortSessionsByRecency } from '../parsing/session-scanner-accumulator'
import { ScannedSessionCollection } from '../parsing/session-root-dedup'
import { canStopParsingSessions } from '../parsing/session-scan-cutoff'
import {
  discoveryFileCandidates,
  dropCodexHardlinkAliases
} from '../discovery/session-scanner-candidates'
import type { SessionParseStats } from '../parse-cache/session-scanner-parse-cache'
import {
  inventoryCwdBucketFiles,
  selectCwdBucketFiles,
  yieldScanInventory,
  type CwdBucketInventory
} from './session-scanner-scope-inventory'
import {
  aiVaultScanWorkload,
  noteAiVaultScanWorkChanged
} from '../scan-lifecycle/ai-vault-scan-progress'
import {
  physicalSessionCandidates,
  type AiVaultScanOptions,
  type FileWithMtime,
  type SessionFileCandidate,
  type SessionFileChoice,
  type SessionFileDiscovery
} from '../session-scanner-types'
import {
  AI_VAULT_SCOPE_CWD_SOURCES,
  scopeOnlyScan,
  scopeWalksAgentFiles
} from './session-scope-cwd'
import {
  lookupScopeCwds,
  mayBeInScope,
  SCOPE_LOOKUP_BATCH
} from './session-scanner-scope-cwd-check'
import {
  candidateFileTime,
  pairAntigravityTranscriptCandidates
} from '../scanners/antigravity/antigravity-transcript-candidates'
import {
  admitsScopedSession,
  bucketPlacementIds,
  effectiveDiscoveryScopePaths,
  isPlacedJournalCandidate,
  resolveScopePlacement,
  type ScopePlacement
} from './session-scope-placed'

export type PreparedScopeScan = {
  buckets: CwdBucketInventory[]
  walkCandidates: SessionFileCandidate[]
  walkSeenPaths: Set<string>
}

type ScopeScanArgs = {
  prepared: PreparedScopeScan
  discoveries: readonly SessionFileDiscovery[]
  options: AiVaultScanOptions
  limit: number
  alreadyParsedFilePaths: ReadonlySet<string>
  platform: NodeJS.Platform
  executionHostId: ExecutionHostId
  issues: AiVaultScanIssue[]
  parseStats: SessionParseStats
  antigravityWorkspaceResolver: AntigravityWorkspaceResolver
  onSessionFound?: (session: AiVaultSession) => void
}

/** Recover scoped sessions omitted by recency discovery using each agent’s cwd source. */
export async function scanInScopeSessions(args: ScopeScanArgs): Promise<AiVaultSession[]> {
  const scopePaths = args.options.scopePaths ?? []
  if (scopePaths.length === 0) {
    return []
  }
  const placement = resolveScopePlacement(args.options)
  const candidates: SessionFileCandidate[] = []
  const scopeOnly = scopeOnlyScan(args.options)
  const inScope = createAiVaultScopeCwdMatcher(scopePaths)
  const workload = aiVaultScanWorkload(args.options.signal)
  for (const inventory of args.prepared.buckets) {
    const files = await selectCwdBucketFiles(inventory, {
      scopePaths: placement.discoveryPaths,
      // These agents skip the recency pass, so cover what it and this pass show together.
      limit: scopeOnly ? args.limit * 2 : args.limit,
      excludedFilePaths: args.alreadyParsedFilePaths,
      issues: args.issues,
      ...bucketPlacementIds(inventory.layout.agent, placement),
      signal: args.options.signal
    })
    const selected = new Set(files.map((file) => file.path))
    let index = 0
    for (const path of workload?.bucketPaths(inventory.layout.agent) ?? []) {
      await yieldScanInventory(index++, args.options.signal)
      if (!selected.has(path)) {
        workload?.settlePath(inventory.layout.agent, path, 'bucket', false)
      }
    }
    for (const file of files) {
      candidates.push({ agent: inventory.layout.agent, file, codexHome: null })
    }
  }
  args.prepared.buckets.length = 0
  noteAiVaultScanWorkChanged(args.options.signal)
  // OMP walks Pi's buckets when it inherits PI_CODING_AGENT_DIR; the Pi parse already labels them.
  const alreadyParsedFilePaths = new Set(args.alreadyParsedFilePaths)
  for (const candidate of candidates) {
    alreadyParsedFilePaths.add(candidate.file.path)
  }
  // Parse prefiltered cwd-bucket agents newest-first so workspace sessions appear immediately.
  candidates.sort((left, right) => right.file.mtimeMs - left.file.mtimeMs)
  const bucketed =
    candidates.length === 0
      ? []
      : await parseSessionCandidates({
          candidates,
          // Each bucket agent was already bounded in selectCwdBucketFiles; don't let one bucket agent starve another.
          limit: candidates.length,
          platform: args.platform,
          executionHostId: args.executionHostId,
          issues: args.issues,
          parseStats: args.parseStats,
          signal: args.options.signal,
          settled: (candidate, parsed) => workload?.settle(candidate, 'bucket', parsed),
          // Unverified bucket files are placed by their parsed cwd.
          admitSession: (s) =>
            admitsScopedSession(s, inScope, placement, scopeOnly || s.agent === 'claude'),
          onSessionFound: args.onSessionFound
        })
  const walked = await walkInScopeSessions(
    {
      prepared: args.prepared,
      discoveries: args.discoveries,
      options: args.options,
      limit: args.limit,
      alreadyParsedFilePaths,
      platform: args.platform,
      executionHostId: args.executionHostId,
      issues: args.issues,
      parseStats: args.parseStats,
      antigravityWorkspaceResolver: args.antigravityWorkspaceResolver,
      onSessionFound: args.onSessionFound
    },
    scopePaths,
    inScope,
    placement
  ).finally(() => clearSessionScopeCwdKnowledge({ clearReadCache: true }))
  return bucketed.length === 0 ? walked : [...bucketed, ...walked]
}

/** Walk non-bucket agents newest first in bounded batches, skipping known out-of-scope versions before parsing. */
async function walkInScopeSessions(
  args: ScopeScanArgs,
  scopePaths: readonly string[],
  inScope: ReturnType<typeof createAiVaultScopeCwdMatcher>,
  placement: ScopePlacement
): Promise<AiVaultSession[]> {
  const signal = args.options.signal
  const candidateInScope =
    placement.discoveryPaths === scopePaths
      ? inScope
      : createAiVaultScopeCwdMatcher(placement.discoveryPaths)
  const candidates = await walkCandidates(args)
  const sessions = new ScannedSessionCollection()
  const workload = aiVaultScanWorkload(signal)
  let stoppedAt = candidates.length
  for (let start = 0; start < candidates.length; start += SCOPE_LOOKUP_BATCH) {
    throwIfAiVaultScanCancelled(signal)
    const chunk = candidates.slice(start, start + SCOPE_LOOKUP_BATCH)
    if (canStopParsingSessions(sessions, args.limit, candidateFileTime(chunk[0]?.file))) {
      stoppedAt = start
      break
    }
    await lookupScopeCwds(chunk, signal)
    await parseSessionCandidates({
      candidates: chunk,
      limit: args.limit,
      sessions,
      platform: args.platform,
      executionHostId: args.executionHostId,
      issues: args.issues,
      parseStats: args.parseStats,
      antigravityWorkspaceResolver: args.antigravityWorkspaceResolver,
      signal,
      listed: false,
      settled: (choice, parsed) => settleWalkChoice(workload, choice, parsed),
      selectCandidate: async (candidate) =>
        isPlacedJournalCandidate(candidate, placement.placedKeys) ||
        (await mayBeInScope(candidate, candidateInScope, args.platform, signal)),
      admitSession: (session) => admitsScopedSession(session, inScope, placement, true),
      onSessionFound: args.onSessionFound
    })
    clearSessionScopeCwdKnowledge({ clearReadCache: true })
  }
  if (stoppedAt < candidates.length) {
    for (let index = stoppedAt; index < candidates.length; index++) {
      await yieldScanInventory(index - stoppedAt, signal)
      settleWalkChoice(workload, candidates[index], false)
    }
    noteAiVaultScanWorkChanged(signal)
  }
  return sortSessionsByRecency(sessions.values()).slice(0, args.limit)
}

/** Pure membership enumeration; pruning and ranking remain execution decisions. */
async function walkInventory(
  args: Pick<ScopeScanArgs, 'discoveries' | 'options'>,
  scopePaths: readonly string[]
): Promise<{ candidates: SessionFileCandidate[]; seenPaths: Set<string> }> {
  const all: SessionFileCandidate[] = []
  const seenPaths = new Set<string>()
  let index = 0
  for (const discovery of args.discoveries) {
    if (!discovery.orcaJournal && !scopeWalksAgentFiles(discovery.agent, scopePaths)) {
      continue
    }
    const files: FileWithMtime[] = []
    for (const collection of [discovery.files, discovery.scopeFiles ?? []]) {
      for (const file of collection) {
        await yieldScanInventory(index++, args.options.signal)
        if (!seenPaths.has(file.path)) {
          seenPaths.add(file.path)
          files.push(file)
        }
      }
    }
    for (const candidate of discoveryFileCandidates(discovery, files, args.options)) {
      all.push(candidate)
    }
  }
  return { candidates: dropCodexHardlinkAliases(all), seenPaths }
}

async function walkCandidates(args: ScopeScanArgs): Promise<SessionFileChoice[]> {
  const { walkCandidates: candidates, walkSeenPaths: seenPaths } = args.prepared
  pruneSessionScopeCwds(seenPaths)
  args.prepared.walkCandidates = []
  args.prepared.walkSeenPaths = new Set()
  const workload = aiVaultScanWorkload(args.options.signal)
  const remaining: SessionFileChoice[] = []
  // Pair like the global pass so a compact Antigravity transcript is read only as its full sibling's fallback.
  for (const [index, choice] of pairAntigravityTranscriptCandidates(candidates).entries()) {
    await yieldScanInventory(index, args.options.signal)
    const aliases = physicalSessionCandidates(choice)
    if (aliases.some((alias) => args.alreadyParsedFilePaths.has(alias.file.path))) {
      settleWalkChoice(workload, choice, false)
    } else {
      remaining.push(choice)
    }
  }
  return remaining
}

function settleWalkChoice(
  workload: ReturnType<typeof aiVaultScanWorkload>,
  choice: SessionFileChoice,
  parsed: boolean
): void {
  for (const alias of physicalSessionCandidates(choice)) {
    workload?.settle(alias, 'walk', parsed)
  }
}

export async function prepareScopeScan(
  args: Pick<ScopeScanArgs, 'discoveries' | 'options' | 'limit'>
): Promise<PreparedScopeScan> {
  const scopePaths = effectiveDiscoveryScopePaths(args.options)
  if (scopePaths.length === 0) {
    return { buckets: [], walkCandidates: [], walkSeenPaths: new Set() }
  }
  const { candidates: walkCandidates, seenPaths: walkSeenPaths } = await walkInventory(
    args,
    scopePaths
  )
  const workload = aiVaultScanWorkload(args.options.signal)
  if (workload) {
    for (const [index, candidate] of walkCandidates.entries()) {
      await yieldScanInventory(index, args.options.signal)
      workload.register(candidate, 'walk')
    }
  }
  const buckets: CwdBucketInventory[] = []
  let issueLimit = SCAN_ISSUE_LIMIT
  let index = 0
  for (const source of Object.values(AI_VAULT_SCOPE_CWD_SOURCES)) {
    if (source.kind !== 'bucket') {
      continue
    }
    const inventory = await inventoryCwdBucketFiles(
      source.layout,
      {
        rootDirs: args.discoveries
          .filter((discovery) => discovery.agent === source.layout.agent && !discovery.orcaJournal)
          .map((discovery) => discovery.rootDir),
        scopePaths,
        limit: args.limit,
        scopeOnly: scopeOnlyScan(args.options),
        excludeArchivedClaude: args.options.includeArchived !== true,
        signal: args.options.signal
      },
      issueLimit
    )
    issueLimit -= inventory.issues.length
    buckets.push(inventory)
    if (workload) {
      for (const { paths } of inventory.directories) {
        for (const path of paths) {
          await yieldScanInventory(index++, args.options.signal)
          workload.registerPath(source.layout.agent, path, 'bucket')
        }
      }
    }
  }
  return { buckets, walkCandidates, walkSeenPaths }
}
