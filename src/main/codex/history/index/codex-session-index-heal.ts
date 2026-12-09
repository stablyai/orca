import { dirname, join } from 'node:path'
import { resolveCodexCommand } from '../../../codex-cli/command'
import { isMissingProviderExecutable } from '../../../provider-process/provider-executable-missing'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../../codex-cli/codex-read-only-app-server-args'
import { buildWslCodexAppServerArgs } from '../../../codex-cli/wsl-codex-command'
import { resolveWslExecutablePath } from '../../../wsl/execution/wsl-executable-path'
import { getCodexSessionBackfillStateDirPath } from '../../configuration/homes/codex-home-paths'
import { resolveCodexSessionBackfillPaths } from '../backfill/codex-session-backfill'
import {
  filterPendingCodexHealThreads,
  type FilterPendingCodexHealOptions
} from './codex-session-index-heal-filter'
import {
  CODEX_SESSION_INDEX_HEAL_STATE_VERSION,
  HEAL_FAILED_STATE_MAX_ENTRIES,
  HEAL_FAILED_THREAD_RETRY_INTERVAL_MS,
  HEAL_UNSUPPORTED_RETRY_INTERVAL_MS,
  capFailedHealEntries,
  hasCodexSessionIndexHealStateChanged,
  prepareDueHealCandidates,
  readCodexSessionIndexHealState,
  readCodexThreadForIndexHeal,
  writeCodexSessionIndexHealState,
  type CodexSessionIndexHealPaths,
  type CodexSessionIndexHealState,
  type HealLedgerOutcome,
  type LoadedCodexSessionIndexHealState,
  type PendingHealThread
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

export type CodexSessionIndexHealSummary = {
  outcome:
    | 'completed'
    | 'stopped'
    | 'backfill-incomplete'
    | 'unsupported'
    | 'aborted'
    | 'up-to-date'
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
  now?: () => number
  loadedState?: LoadedCodexSessionIndexHealState
  /** When true, more bounded recovery chunks remain so overflow backoff is not renewed yet. */
  hasMoreRecoveryChunks?: boolean
  /** Runs after each batch with the reads it settled; a failure is logged, not fatal. */
  afterBatch?: (settled: readonly CodexSettledThreadRead[]) => Promise<void>
}

export type CodexSettledThreadRead = { threadId: string; outcome: HealLedgerOutcome }
export type CodexThreadReadOutcome = HealLedgerOutcome
export type CodexThreadReadPassOutcome = 'completed' | 'stopped' | 'unsupported' | 'aborted'

export function resolveCodexSessionIndexHealPaths(
  systemCodexHomePathOverride?: string
): CodexSessionIndexHealPaths {
  const { systemSessionsRoot } = resolveCodexSessionBackfillPaths(systemCodexHomePathOverride)
  return {
    systemSessionsRoot,
    healStatePath: join(getCodexSessionBackfillStateDirPath(), 'index-heal-state.json')
  }
}

const HEAL_OUTCOME_FIELD = {
  healed: 'healedThreads',
  missing: 'missingThreads',
  failed: 'failedThreads'
} as const

function createHealSummary(
  outcome: CodexSessionIndexHealSummary['outcome'],
  pendingThreads = 0
): CodexSessionIndexHealSummary {
  return { outcome, pendingThreads, healedThreads: 0, missingThreads: 0, failedThreads: 0 }
}

export async function runCodexSessionIndexHeal(
  paths: CodexSessionIndexHealPaths,
  candidates: readonly PendingHealThread[],
  options: CodexSessionIndexHealOptions = {}
): Promise<CodexSessionIndexHealSummary> {
  const now = options.now?.() ?? Date.now()
  const loaded = options.loadedState ?? (await readCodexSessionIndexHealState(paths))
  if (loaded.readError) {
    return createHealSummary('aborted', candidates.length)
  }
  const state = loaded.state
  if (
    state.unsupportedAt !== undefined &&
    now - state.unsupportedAt < HEAL_UNSUPPORTED_RETRY_INTERVAL_MS
  ) {
    return createHealSummary('unsupported', candidates.length)
  }
  if (state.overflowRetryAt !== undefined && now < state.overflowRetryAt) {
    return createHealSummary('up-to-date')
  }

  const shouldStop = options.shouldStop ?? ((): boolean => false)
  const filterInput = await prepareDueHealCandidates(candidates, state.failed, now, shouldStop)
  if (!filterInput) {
    return createHealSummary('stopped')
  }
  if (filterInput.length === 0) {
    const cleared: CodexSessionIndexHealState = {
      v: CODEX_SESSION_INDEX_HEAL_STATE_VERSION,
      systemSessionsRoot: paths.systemSessionsRoot,
      failed: capFailedHealEntries(state.failed)
    }
    if (
      hasCodexSessionIndexHealStateChanged(loaded, cleared) &&
      !writeCodexSessionIndexHealState(paths, cleared)
    ) {
      return createHealSummary('aborted')
    }
    return createHealSummary('up-to-date')
  }

  const summary = createHealSummary('completed', filterInput.length)
  const codexHomePath = dirname(paths.systemSessionsRoot)
  const filtered = await filterPendingCodexHealThreads(codexHomePath, filterInput, {
    ...options,
    shouldStop
  })
  if (filtered.outcome !== 'ready') {
    // Backfill in progress or stop requested: leave state untouched and marker uncertified.
    return { ...summary, outcome: filtered.outcome }
  }

  const nextFailed: Record<string, number> = { ...state.failed }
  for (const skipped of filtered.skipped) {
    delete nextFailed[skipped.threadId]
  }
  summary.pendingThreads = filtered.toHeal.length
  let outcome: CodexThreadReadPassOutcome = 'completed'
  if (filtered.toHeal.length > 0) {
    outcome = await readCodexThreadsForIndexHeal(
      codexHomePath,
      filtered.toHeal,
      (thread, readOutcome) => {
        summary[HEAL_OUTCOME_FIELD[readOutcome]] += 1
        if (readOutcome === 'failed') {
          nextFailed[thread.threadId] = now + HEAL_FAILED_THREAD_RETRY_INTERVAL_MS
        } else {
          delete nextFailed[thread.threadId]
        }
      },
      { ...options, shouldStop }
    )
  }
  const overflowed = Object.keys(nextFailed).length > HEAL_FAILED_STATE_MAX_ENTRIES
  const nextOverflowRetryAt = overflowed
    ? options.hasMoreRecoveryChunks
      ? now
      : now + HEAL_FAILED_THREAD_RETRY_INTERVAL_MS
    : outcome === 'completed' && !options.hasMoreRecoveryChunks
      ? undefined
      : state.overflowRetryAt
  const nextUnsupportedAt =
    outcome === 'unsupported' ? now : outcome === 'completed' ? undefined : state.unsupportedAt
  const nextState: CodexSessionIndexHealState = {
    v: CODEX_SESSION_INDEX_HEAL_STATE_VERSION,
    systemSessionsRoot: paths.systemSessionsRoot,
    ...(nextUnsupportedAt !== undefined ? { unsupportedAt: nextUnsupportedAt } : {}),
    ...(nextOverflowRetryAt !== undefined ? { overflowRetryAt: nextOverflowRetryAt } : {}),
    failed: capFailedHealEntries(nextFailed)
  }
  if (
    hasCodexSessionIndexHealStateChanged(loaded, nextState) &&
    !writeCodexSessionIndexHealState(paths, nextState)
  ) {
    return { ...summary, outcome: 'aborted' }
  }
  return outcome !== 'completed' || shouldStop()
    ? { ...summary, outcome: outcome === 'completed' ? 'stopped' : outcome }
    : summary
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
