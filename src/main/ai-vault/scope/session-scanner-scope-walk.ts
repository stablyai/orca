import { SCAN_ISSUE_LIMIT } from '../parsing/session-scan-issues'
import {
  aiVaultSessionInScope,
  createAiVaultScopeCwdMatcher
} from '../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import type {
  AiVaultScanIssue,
  AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'
import { throwIfAiVaultScanCancelled } from '../scan-lifecycle/ai-vault-scan-cancellation'
import {
  lookupSessionScopeCwds,
  clearSessionScopeCwdKnowledge,
  pruneSessionScopeCwds,
  resolveSessionScopeCwd,
  storeSessionScopeCwd,
  type SessionScopeCwdStamp
} from '../parse-cache/session-parse-cache-store'
import type { AntigravityWorkspaceResolver } from '../scanners/antigravity/session-scanner-antigravity-history'
import { parseSessionCandidates } from '../parsing/session-scanner-candidate-parse'
import { sessionSortTime } from '../parsing/session-scanner-accumulator'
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
  fileVersionStamp,
  type AiVaultScanOptions,
  type FileWithMtime,
  type SessionFileCandidate,
  type SessionFileDiscovery
} from '../session-scanner-types'
import {
  AI_VAULT_SCOPE_CWD_SOURCES,
  matchesScopeCwd,
  scopeOnlyScan,
  scopeWalksAgentFiles
} from './session-scope-cwd'
import { isOrcaJournalSessionPath } from '../../../shared/ai-vault/session-display/orca-journal-session-path'
import { sidecarUnchanged } from '../parse-cache/session-sidecar-stat'
import { prioritizeAntigravityTranscriptCandidates } from '../scanners/antigravity/antigravity-transcript-candidates'

type ScopeScanArgs = {
  inventory: CwdBucketInventory[]
  discoveries: readonly SessionFileDiscovery[]
  options: AiVaultScanOptions
  limit: number
  alreadyParsedFilePaths: ReadonlySet<string>
  platform: NodeJS.Platform
  executionHostId: ExecutionHostId
  issues: AiVaultScanIssue[]
  parseStats: SessionParseStats
  antigravityWorkspaceResolver: AntigravityWorkspaceResolver
}

/** Recover scoped sessions omitted by recency discovery using each agent’s cwd source. */
export async function scanInScopeSessions(args: ScopeScanArgs): Promise<AiVaultSession[]> {
  const scopePaths = args.options.scopePaths ?? []
  if (scopePaths.length === 0) {
    return []
  }
  const candidates: SessionFileCandidate[] = []
  const scopeOnly = scopeOnlyScan(args.options)
  const inScope = scopeOnly ? createAiVaultScopeCwdMatcher(scopePaths) : null
  const workload = aiVaultScanWorkload(args.options.signal)
  for (const inventory of args.inventory) {
    const files = await selectCwdBucketFiles(inventory, {
      scopePaths,
      // These agents skip the recency pass, so cover what it and this pass show together.
      limit: scopeOnly ? args.limit * 2 : args.limit,
      excludedFilePaths: args.alreadyParsedFilePaths,
      issues: args.issues,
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
  args.inventory.length = 0
  noteAiVaultScanWorkChanged(args.options.signal)
  // OMP walks Pi's buckets when it inherits PI_CODING_AGENT_DIR; the Pi parse already labels them.
  const alreadyParsedFilePaths = new Set(args.alreadyParsedFilePaths)
  for (const candidate of candidates) {
    alreadyParsedFilePaths.add(candidate.file.path)
  }
  const walked = await walkInScopeSessions({ ...args, alreadyParsedFilePaths }, scopePaths).finally(
    clearSessionScopeCwdKnowledge
  )
  if (candidates.length === 0) {
    return walked
  }
  const bucketed = await parseSessionCandidates({
    candidates,
    limit: candidates.length,
    platform: args.platform,
    executionHostId: args.executionHostId,
    issues: args.issues,
    parseStats: args.parseStats,
    signal: args.options.signal,
    settled: (candidate, parsed) => workload?.settle(candidate, 'bucket', parsed),
    // Unverified bucket files are placed by their parsed cwd.
    admitSession: inScope ? (session) => aiVaultSessionInScope(inScope, session) : undefined
  })
  return [...bucketed, ...walked]
}

/** Walk non-bucket agents newest first, skipping only known out-of-scope versions before parsing. */
async function walkInScopeSessions(
  args: ScopeScanArgs,
  scopePaths: readonly string[]
): Promise<AiVaultSession[]> {
  const signal = args.options.signal
  const inScope = createAiVaultScopeCwdMatcher(scopePaths)
  const candidates = await walkCandidates(args, scopePaths)
  await lookupScopeCwds(candidates, signal)
  const sessions = await parseSessionCandidates({
    candidates,
    limit: args.limit,
    platform: args.platform,
    executionHostId: args.executionHostId,
    issues: args.issues,
    parseStats: args.parseStats,
    antigravityWorkspaceResolver: args.antigravityWorkspaceResolver,
    signal,
    listed: false,
    settled: (candidate, parsed) => aiVaultScanWorkload(signal)?.settle(candidate, 'walk', parsed),
    selectCandidate: (candidate) => mayBeInScope(candidate, inScope, args.platform, signal),
    admitSession: (session) => inScope(session.cwd, session.filePath)
  })
  return sessions
    .sort((left, right) => sessionSortTime(right) - sessionSortTime(left))
    .slice(0, args.limit)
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

async function walkCandidates(
  args: ScopeScanArgs,
  scopePaths: readonly string[]
): Promise<SessionFileCandidate[]> {
  const { candidates, seenPaths } = await walkInventory(args, scopePaths)
  pruneSessionScopeCwds(seenPaths)
  const workload = aiVaultScanWorkload(args.options.signal)
  const remaining: SessionFileCandidate[] = []
  for (const [index, candidate] of candidates.entries()) {
    await yieldScanInventory(index, args.options.signal)
    if (args.alreadyParsedFilePaths.has(candidate.file.path)) {
      workload?.settle(candidate, 'walk', false)
    } else {
      remaining.push(candidate)
    }
  }
  return prioritizeAntigravityTranscriptCandidates(
    remaining,
    (candidate) => candidate.agent === 'antigravity'
  )
}

export async function prepareScopeScan(
  args: Pick<ScopeScanArgs, 'discoveries' | 'options' | 'limit'>
): Promise<CwdBucketInventory[]> {
  const scopePaths = args.options.scopePaths ?? []
  if (scopePaths.length === 0) {
    return []
  }
  const workload = aiVaultScanWorkload(args.options.signal)
  if (workload) {
    const { candidates } = await walkInventory(args, scopePaths)
    for (const [index, candidate] of candidates.entries()) {
      await yieldScanInventory(index, args.options.signal)
      workload.register(candidate, 'walk')
    }
  }
  const inventories: CwdBucketInventory[] = []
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
        signal: args.options.signal
      },
      issueLimit
    )
    issueLimit -= inventory.issues.length
    inventories.push(inventory)
    if (workload) {
      for (const { paths } of inventory.directories) {
        for (const path of paths) {
          await yieldScanInventory(index++, args.options.signal)
          workload.registerPath(source.layout.agent, path, 'bucket')
        }
      }
    }
  }
  return inventories
}

// Yield between database lookup batches to keep scanner requests responsive.
const SCOPE_LOOKUP_BATCH = 500

async function lookupScopeCwds(
  candidates: readonly SessionFileCandidate[],
  signal: AbortSignal | undefined
): Promise<void> {
  // The Antigravity fold has no cwd until the per-scan history join runs.
  const paths = candidates
    .filter((candidate) => !candidate.antigravityHistoryPath)
    .map((candidate) => candidate.file.path)
  for (let start = 0; start < paths.length; start += SCOPE_LOOKUP_BATCH) {
    throwIfAiVaultScanCancelled(signal)
    lookupSessionScopeCwds(paths.slice(start, start + SCOPE_LOOKUP_BATCH))
    await yieldToEventLoop()
  }
}

/** Skip known absent or out-of-scope cwds; cache readable versions to avoid repeated header reads. */
async function mayBeInScope(
  candidate: SessionFileCandidate,
  inScope: ReturnType<typeof createAiVaultScopeCwdMatcher>,
  platform: NodeJS.Platform,
  signal: AbortSignal | undefined
): Promise<boolean> {
  const { file } = candidate
  if (candidate.antigravityHistoryPath) {
    return true
  }
  const resolve = () =>
    resolveSessionScopeCwd(file.path, (stamp) => stampMatchesFile(stamp, file, platform))
  let known = resolve()
  const source = AI_VAULT_SCOPE_CWD_SOURCES[candidate.agent]
  if (known === 'read' && source.kind === 'read' && !isOrcaJournalSessionPath(file.path)) {
    const read = await source.readCwd(candidate, signal)
    throwIfAiVaultScanCancelled(signal)
    if (read !== null) {
      storeSessionScopeCwd(file.path, {
        mtimeMs: file.mtimeMs,
        sizeBytes: fileVersionStamp(file) ?? null,
        platform,
        cwd: read.cwd,
        ...(file.sidecar === undefined ? {} : { sidecar: file.sidecar })
      })
    }
    known = resolve()
  }
  return typeof known === 'string' || matchesScopeCwd(candidate, known.cwd, inScope, signal)
}

function stampMatchesFile(
  stamp: SessionScopeCwdStamp,
  file: FileWithMtime,
  platform: NodeJS.Platform
): boolean {
  const fileStamp = fileVersionStamp(file)
  return (
    stamp.platform === platform &&
    stamp.mtimeMs === file.mtimeMs &&
    (stamp.sizeBytes === null || fileStamp === undefined || stamp.sizeBytes === fileStamp) &&
    sidecarUnchanged(stamp.sidecar, file.sidecar)
  )
}
