import { dirname, join } from 'node:path'
import { resolveCodexCommand } from '../../../codex-cli/command'
import { isMissingProviderExecutable } from '../../../provider-process/provider-executable-missing'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../../codex-cli/codex-read-only-app-server-args'
import { buildWslCodexAppServerArgs } from '../../../codex-cli/wsl-codex-command'
import { resolveWslExecutablePath } from '../../../wsl/execution/wsl-executable-path'
import { getCodexSessionBackfillStateDirPath } from '../../configuration/homes/codex-home-paths'
import { resolveBackgroundBackfillPaths } from '../backfill/codex-session-backfill-paths'
import {
  filterPendingCodexHealThreads,
  type FilterPendingCodexHealOptions
} from './codex-session-index-heal-filter'
import {
  appendHealLedgerRecords,
  collectPendingHealThreads,
  isHealMarkerCurrent,
  readAuditLogSize,
  readCodexThreadForIndexHeal,
  writeHealMarker,
  type CodexSessionIndexHealPaths,
  type HealLedgerOutcome,
  type HealLedgerRecord
} from './codex-session-index-heal-state'
import {
  isCodexAppServerUnsupportedError,
  runCodexAppServerSession,
  type CodexAppServerInvocation,
  type CodexAppServerRpc
} from '../../app-server/codex-app-server-session'

// Codex's SQLite backfill is one-shot; thread/read indexes rollouts hardlinked in later.

// Bounded sessions and concurrency limit memory, stalled work and background I/O.
const HEAL_READS_PER_SERVER_SESSION = 250
const HEAL_READ_CONCURRENCY = 2
const HEAL_BATCH_TIMEOUT_BASE_MS = 15_000
const HEAL_BATCH_TIMEOUT_PER_READ_MS = 2_000
// Cap batch deadline at the prior 50-read ceiling so a stalled child cannot hang 515s.
const HEAL_BATCH_TIMEOUT_MAX_MS = 115_000
const HEAL_SINGLE_READ_TIMEOUT_MS = 15_000
// Chunk skipped-ledger JSON serialization so 38k+ skipped threads never block main >50ms.
const HEAL_SKIPPED_LEDGER_BATCH_SIZE = 2_000

export type CodexSessionIndexHealSummary = {
  outcome: 'completed' | 'stopped' | 'unsupported' | 'aborted' | 'up-to-date'
  pendingThreads: number
  healedThreads: number
  missingThreads: number
  failedThreads: number
}

export type CodexSessionIndexHealOptions = FilterPendingCodexHealOptions & {
  buildInvocation?: (codexHomePath: string, timeoutMs: number) => CodexAppServerInvocation
  runSession?: (
    invocation: CodexAppServerInvocation,
    body: (rpc: CodexAppServerRpc) => Promise<void>
  ) => Promise<void>
  readsPerServerSession?: number
  readConcurrency?: number
  interBatchDelayMs?: number
  /** Runs after each batch with the reads it settled; a failure is logged, not fatal. */
  afterBatch?: (settled: readonly CodexSettledThreadRead[]) => Promise<void>
}

export type CodexSettledThreadRead = { threadId: string; outcome: HealLedgerOutcome }

export type CodexThreadReadOutcome = HealLedgerOutcome

export type CodexThreadReadPassOutcome = 'completed' | 'stopped' | 'unsupported' | 'aborted'

let backgroundHealTask: Promise<CodexSessionIndexHealSummary | null> | null = null

export function resolveCodexSessionIndexHealPaths(
  systemCodexHomePathOverride?: string
): CodexSessionIndexHealPaths {
  const { auditLogPath, systemSessionsRoot } = resolveBackgroundBackfillPaths(
    systemCodexHomePathOverride
  )
  const stateDir = getCodexSessionBackfillStateDirPath()
  return {
    auditLogPath,
    systemSessionsRoot,
    healLedgerPath: join(stateDir, 'index-heal-ledger.jsonl'),
    healMarkerPath: join(stateDir, 'index-heal-complete.json')
  }
}

const HEAL_OUTCOME_FIELD = {
  healed: 'healedThreads',
  missing: 'missingThreads',
  failed: 'failedThreads'
} as const

export function startCodexSessionIndexHealInBackground(
  options: CodexSessionIndexHealOptions = {},
  systemCodexHomePathOverride?: string
): Promise<CodexSessionIndexHealSummary | null> {
  if (backgroundHealTask) {
    return backgroundHealTask
  }
  const task = runCodexSessionIndexHeal(
    resolveCodexSessionIndexHealPaths(systemCodexHomePathOverride),
    options
  ).catch((error: unknown) => {
    console.warn('[codex-session-index-heal] Background index heal failed:', error)
    return null
  })
  backgroundHealTask = task
  void task.finally(() => {
    if (backgroundHealTask === task) {
      backgroundHealTask = null
    }
  })
  return task
}

function createHealSummary(
  outcome: CodexSessionIndexHealSummary['outcome'],
  pendingThreads = 0
): CodexSessionIndexHealSummary {
  return { outcome, pendingThreads, healedThreads: 0, missingThreads: 0, failedThreads: 0 }
}

export async function runCodexSessionIndexHeal(
  paths: CodexSessionIndexHealPaths,
  options: CodexSessionIndexHealOptions = {}
): Promise<CodexSessionIndexHealSummary> {
  const auditBytes = await readAuditLogSize(paths.auditLogPath)
  if (await isHealMarkerCurrent(paths, auditBytes)) {
    return createHealSummary('up-to-date')
  }

  const pending = await collectPendingHealThreads(paths)
  const summary = createHealSummary('completed', pending.length)
  const shouldStop = options.shouldStop ?? ((): boolean => false)
  const codexHomePath = dirname(paths.systemSessionsRoot)
  const filtered = await filterPendingCodexHealThreads(
    codexHomePath,
    pending.map((thread) => ({ ...thread, rolloutPaths: [thread.rolloutPath] })),
    { ...options, shouldStop }
  )
  if (filtered.outcome !== 'ready') {
    // Backfill in progress or stop requested: leave marker uncertified so a later pass checks again.
    return { ...summary, outcome: 'stopped' }
  }
  for (let offset = 0; offset < filtered.skipped.length; offset += HEAL_SKIPPED_LEDGER_BATCH_SIZE) {
    if (shouldStop()) {
      return { ...summary, outcome: 'stopped' }
    }
    const chunk = filtered.skipped
      .slice(offset, offset + HEAL_SKIPPED_LEDGER_BATCH_SIZE)
      .map(({ threadId, auditRecordId }) => ({
        threadId,
        outcome: 'healed' as const,
        auditRecordId
      }))
    if (!(await appendHealLedgerRecords(paths, chunk))) {
      return { ...summary, outcome: 'aborted' }
    }
  }
  summary.pendingThreads = filtered.toHeal.length
  if (filtered.toHeal.length === 0) {
    await writeHealMarker(paths, auditBytes, summary)
    return summary
  }

  const unrecorded: HealLedgerRecord[] = []
  let ledgerWriteFailed = false
  const outcome = await readCodexThreadsForIndexHeal(
    codexHomePath,
    filtered.toHeal,
    (thread, readOutcome) => {
      summary[HEAL_OUTCOME_FIELD[readOutcome]] += 1
      unrecorded.push({
        threadId: thread.threadId,
        outcome: readOutcome,
        auditRecordId: thread.auditRecordId
      })
    },
    {
      ...options,
      shouldStop: () => ledgerWriteFailed || shouldStop(),
      afterBatch: async (settled) => {
        if (!(await appendHealLedgerRecords(paths, unrecorded.splice(0)))) {
          ledgerWriteFailed = true
        }
        await options.afterBatch?.(settled)
      }
    }
  )
  if (ledgerWriteFailed) {
    // Certifying an unrecorded outcome would permanently suppress its retry.
    return { ...summary, outcome: 'aborted' }
  }
  if (outcome === 'unsupported') {
    await writeHealMarker(paths, auditBytes, summary, { unsupportedAt: Date.now() })
  }
  if (outcome !== 'completed' || shouldStop()) {
    return { ...summary, outcome: outcome === 'completed' ? 'stopped' : outcome }
  }
  const retry = summary.failedThreads > 0 ? { retryableFailureAt: Date.now() } : undefined
  await writeHealMarker(paths, auditBytes, summary, retry)
  return summary
}

/** Transport failures and SQLite contention leave affected reads unreported for retry. */
export async function readCodexThreadsForIndexHeal<T extends { threadId: string }>(
  codexHomePath: string,
  threads: readonly T[],
  onOutcome: (thread: T, outcome: CodexThreadReadOutcome) => void,
  options: CodexSessionIndexHealOptions = {}
): Promise<CodexThreadReadPassOutcome> {
  const buildInvocation = options.buildInvocation ?? buildNativeHealInvocation
  const runSession = options.runSession ?? runCodexAppServerSession
  const readsPerServerSession = resolveHealWorkLimit(
    options.readsPerServerSession,
    HEAL_READS_PER_SERVER_SESSION
  )
  const readConcurrency = resolveHealWorkLimit(options.readConcurrency, HEAL_READ_CONCURRENCY)
  const interBatchDelayMs = options.interBatchDelayMs ?? 0
  const shouldStop = options.shouldStop ?? ((): boolean => false)

  for (let offset = 0; offset < threads.length; offset += readsPerServerSession) {
    if (shouldStop()) {
      return 'stopped'
    }
    if (offset > 0 && interBatchDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, interBatchDelayMs))
      if (shouldStop()) {
        return 'stopped'
      }
    }
    const batch = threads.slice(offset, offset + readsPerServerSession)
    const timeoutMs = Math.min(
      HEAL_BATCH_TIMEOUT_BASE_MS + HEAL_BATCH_TIMEOUT_PER_READ_MS * batch.length,
      HEAL_BATCH_TIMEOUT_MAX_MS
    )
    const settled: CodexSettledThreadRead[] = []
    const invocation = buildInvocation(codexHomePath, timeoutMs)
    try {
      await runSession(invocation, async (rpc) => {
        let nextIndex = 0
        const worker = async (): Promise<void> => {
          while (nextIndex < batch.length && !shouldStop()) {
            const thread = batch[nextIndex]
            nextIndex += 1
            const outcome = await readCodexThreadForIndexHeal(
              rpc,
              thread.threadId,
              HEAL_SINGLE_READ_TIMEOUT_MS
            )
            settled.push({ threadId: thread.threadId, outcome })
            onOutcome(thread, outcome)
          }
        }
        await Promise.all(Array.from({ length: readConcurrency }, () => worker()))
      })
    } catch (error) {
      await runAfterBatch(options.afterBatch, settled)
      if (shouldStop()) {
        return 'stopped'
      }
      if (isCodexAppServerUnsupportedError(error)) {
        return 'unsupported'
      }
      // Without a Codex CLI there is nothing to heal yet; retry quietly once it is installed.
      if (isMissingProviderExecutable(error, invocation.command)) {
        return 'aborted'
      }
      console.warn('[codex-session-index-heal] Heal batch aborted:', error)
      return 'aborted'
    }
    await runAfterBatch(options.afterBatch, settled)
  }
  return 'completed'
}

async function runAfterBatch(
  afterBatch: CodexSessionIndexHealOptions['afterBatch'],
  settled: readonly CodexSettledThreadRead[]
): Promise<void> {
  if (!afterBatch || settled.length === 0) {
    return
  }
  try {
    await afterBatch(settled)
  } catch (error) {
    console.warn('[codex-session-index-heal] Post-batch bookkeeping failed:', error)
  }
}

function resolveHealWorkLimit(value: number | undefined, maximum: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.min(Math.floor(value), maximum)
    : maximum
}

export function buildNativeHealInvocation(
  codexHomePath: string,
  timeoutMs: number
): CodexAppServerInvocation {
  const command = resolveCodexCommand()
  return {
    command,
    // Disable plugins so batch teardown cannot leave marketplace clones running.
    args: [...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS],
    cliPath: command,
    // Override inherited managed homes to avoid indexing the wrong database.
    env: { CODEX_HOME: codexHomePath },
    timeoutMs
  }
}

/** Runs the distro's own codex against a guest home; Windows cannot open its sqlite over 9p. */
export function buildWslHealInvocation(
  distro: string,
  linuxCodexHomePath: string,
  timeoutMs: number
): CodexAppServerInvocation {
  return {
    command: resolveWslExecutablePath(),
    args: buildWslCodexAppServerArgs(distro, linuxCodexHomePath, [
      ...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS
    ]),
    // Why null: the guest resolves `codex` inside the distro, so a host path pairs nothing.
    cliPath: null,
    timeoutMs
  }
}
