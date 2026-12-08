import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { CodexStateDbBackfillRead } from '../../../foreign-sqlite-readers/codex-state-db-backfill-result'
import { readCodexStateDbBackfillFromWorker } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { isBackfillDistroBlocked } from './codex-backfill-wsl-gate'
import type { CodexStateDbBackfillPendingState, CodexStateDbBackfillStatus } from './codex-state-db'

export type CodexStateDbBackfillPendingRead = CodexStateDbBackfillRead & {
  pending: CodexStateDbBackfillPendingState
}

/** 'no-answer': the worker timed out or died, which says nothing about the index itself. */
export type CodexStateDbBackfillPollStatus = CodexStateDbBackfillStatus | { kind: 'no-answer' }

// Focus refreshes and launches within this window reuse one read per home.
const READ_TTL_MS = 60_000

type Dependencies = {
  readWorker: typeof readCodexStateDbBackfillFromWorker
  isDistroBlocked: (codexHomePath: string) => Promise<boolean>
  now: () => number
}

const defaultDependencies: Dependencies = {
  readWorker: readCodexStateDbBackfillFromWorker,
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

async function readHome(codexHomePath: string): Promise<CodexStateDbBackfillPendingRead> {
  if (parseWslUncPath(codexHomePath) && (await dependencies.isDistroBlocked(codexHomePath))) {
    return STOPPED_DISTRO_READ
  }
  const read = await readWorker(codexHomePath, true)
  return read
    ? { status: read.status, pending: read.pending ?? 'unreadable' }
    : { status: { kind: 'unreadable', stateDbPath: '', error: 'no answer' }, pending: 'unreadable' }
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
      // A stopped distro's answer is not kept: the next read after it starts must look again.
      if (inFlightReads.get(key) === read && result !== STOPPED_DISTRO_READ) {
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

/** Uncached for recovery's progress polls; the caller gates the distro before each poll. */
export async function readCodexStateDbBackfillStatusOffMain(
  codexHomePath: string
): Promise<CodexStateDbBackfillPollStatus> {
  return (await readWorker(codexHomePath, false))?.status ?? { kind: 'no-answer' }
}

/** Recovery changed the index: the next pending check must read it again, joining no older read. */
export function forgetCodexStateDbBackfillRead(codexHomePath: string): void {
  const key = normalizeRuntimePathForComparison(codexHomePath)
  cachedReads.delete(key)
  inFlightReads.delete(key)
  generations.set(key, (generations.get(key) ?? 0) + 1)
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
