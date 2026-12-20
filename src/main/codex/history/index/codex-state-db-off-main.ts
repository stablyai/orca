import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { CodexStateDbBackfillRead } from '../../../foreign-sqlite-readers/codex-state-db-backfill-result'
import {
  readCodexStateDbBackfillFromWorker,
  readCodexStateDbIndexedThreadsFromWorker
} from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { isBackfillDistroBlocked } from './codex-backfill-wsl-gate'
import type {
  CodexStateDbBackfillPendingState,
  CodexStateDbBackfillStatus,
  CodexStateDbIndexedThreadsResult
} from './codex-state-db'

export type CodexStateDbBackfillPendingRead = CodexStateDbBackfillRead & {
  pending: CodexStateDbBackfillPendingState
}

/** 'no-answer': the worker timed out or died, which says nothing about the index itself. */
export type CodexStateDbBackfillPollStatus = CodexStateDbBackfillStatus | { kind: 'no-answer' }

// Focus refreshes and launches within this window reuse one read per home.
const READ_TTL_MS = 60_000

type Dependencies = {
  readWorker: typeof readCodexStateDbBackfillFromWorker
  readIndexedThreadsWorker: typeof readCodexStateDbIndexedThreadsFromWorker
  isDistroBlocked: (codexHomePath: string) => Promise<boolean>
  now: () => number
}

const defaultDependencies: Dependencies = {
  readWorker: readCodexStateDbBackfillFromWorker,
  // Wrapper avoids eager property lookup at import time for tests that partially mock the spawn module.
  readIndexedThreadsWorker: (request) => readCodexStateDbIndexedThreadsFromWorker(request),
  isDistroBlocked: isBackfillDistroBlocked,
  now: Date.now
}
let dependencies = defaultDependencies

const cachedReads = new Map<string, { read: CodexStateDbBackfillPendingRead; at: number }>()
const inFlightReads = new Map<string, Promise<CodexStateDbBackfillPendingRead>>()
const generations = new Map<string, number>()

function readWorker(codexHomePath: string, countSessions: boolean) {
  const sqliteHomeEnv = process.env.CODEX_SQLITE_HOME ?? null
  const generation = generations.get(normalizeRuntimePathForComparison(codexHomePath)) ?? 0
  return dependencies.readWorker({ codexHomePath, sqliteHomeEnv, countSessions }, generation)
}

// A stopped distro is never touched: a UNC read would boot it (E9), so the answer is unknown.
const STOPPED_DISTRO_READ: CodexStateDbBackfillPendingRead = {
  status: {
    kind: 'unreadable',
    stateDbPath: '',
    error: 'WSL distro is not running'
  },
  pending: 'unreadable'
}

// The worker timed out, was busy or died: unknown, and never cached, so the next check asks again.
const NO_ANSWER_READ: CodexStateDbBackfillPendingRead = {
  status: { kind: 'unreadable', stateDbPath: '', error: 'Codex state reader did not answer' },
  pending: 'unreadable'
}

async function readHome(codexHomePath: string): Promise<CodexStateDbBackfillPendingRead> {
  if (parseWslUncPath(codexHomePath) && (await dependencies.isDistroBlocked(codexHomePath))) {
    return STOPPED_DISTRO_READ
  }
  const read = await readWorker(codexHomePath, true)
  return read ? { status: read.status, pending: read.pending ?? 'unreadable' } : NO_ANSWER_READ
}

/**
 * Backfill status plus pending state, read on the foreign SQLite reader worker: the open can wait
 * on a WAL rebuild, and a WSL home's listings and open cross 9P. Cached briefly, shared in flight.
 */
export async function readCodexStateDbBackfillOffMain(
  codexHomePath: string,
  options?: { fresh?: boolean }
): Promise<CodexStateDbBackfillPendingRead> {
  if (options?.fresh) {
    forgetCodexStateDbBackfillRead(codexHomePath)
  }
  const key = normalizeRuntimePathForComparison(codexHomePath)
  const cached = cachedReads.get(key)
  if (cached && dependencies.now() - cached.at < READ_TTL_MS) {
    return cached.read
  }
  const pending = inFlightReads.get(key)
  if (pending) {
    return pending
  }
  const read = readHome(codexHomePath)
    .then((result) => {
      // Only real answers are kept; a stopped distro or a silent worker must be asked again.
      const answered = result !== STOPPED_DISTRO_READ && result !== NO_ANSWER_READ
      if (inFlightReads.get(key) === read && answered) {
        cachedReads.set(key, { read: result, at: dependencies.now() })
      }
      return result
    })
    .finally(() => {
      if (inFlightReads.get(key) === read) {
        inFlightReads.delete(key)
      }
    })
  inFlightReads.set(key, read)
  return read
}

export async function readCodexStateDbBackfillPendingStateOffMain(
  codexHomePath: string
): Promise<CodexStateDbBackfillPendingState> {
  return (await readCodexStateDbBackfillOffMain(codexHomePath)).pending
}

/**
 * Uncached for recovery's progress polls; the caller gates the distro before each poll. An abort
 * (shutdown) stops waiting at once; the worker's own timeout still bounds the read itself.
 */
export async function readCodexStateDbBackfillStatusOffMain(
  codexHomePath: string,
  signal?: AbortSignal
): Promise<CodexStateDbBackfillPollStatus> {
  const noAnswer: CodexStateDbBackfillPollStatus = { kind: 'no-answer' }
  if (signal?.aborted) {
    return noAnswer
  }
  let onAbort: (() => void) | undefined
  const aborted = new Promise<null>((resolve) => {
    onAbort = () => resolve(null)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
  try {
    const read = await Promise.race([readWorker(codexHomePath, false), aborted])
    return read?.status ?? noAnswer
  } finally {
    if (onAbort) {
      signal?.removeEventListener('abort', onAbort)
    }
  }
}

/** Recovery changed the index: the next pending check must read it again, joining no older read. */
export function forgetCodexStateDbBackfillRead(codexHomePath: string): void {
  const key = normalizeRuntimePathForComparison(codexHomePath)
  cachedReads.delete(key)
  inFlightReads.delete(key)
  generations.set(key, (generations.get(key) ?? 0) + 1)
}

/** Checks backfill_state and which threadIds exist in Codex's threads table, off main. */
export async function readCodexStateDbIndexedThreadsOffMain(
  codexHomePath: string,
  threadIds: readonly string[],
  options?: { includeMetadata: boolean }
): Promise<CodexStateDbIndexedThreadsResult> {
  const isWslHome = Boolean(parseWslUncPath(codexHomePath))
  if (isWslHome && (await dependencies.isDistroBlocked(codexHomePath))) {
    return { kind: 'unreadable', error: 'WSL distro is not running' }
  }
  // Host CODEX_SQLITE_HOME is not forwarded into WSL guest invocations.
  const sqliteHomeEnv = isWslHome ? null : (process.env.CODEX_SQLITE_HOME ?? null)
  const result = await dependencies.readIndexedThreadsWorker({
    codexHomePath,
    sqliteHomeEnv,
    threadIds,
    ...options
  })
  return result ?? { kind: 'unreadable', error: 'Codex state reader did not answer' }
}

export const _internals = {
  setDependenciesForTests(override: Partial<Dependencies> | null): void {
    dependencies = override ? { ...defaultDependencies, ...override } : defaultDependencies
  },
  resetForTests(): void {
    cachedReads.clear()
    inFlightReads.clear()
    generations.clear()
    dependencies = defaultDependencies
  }
}
