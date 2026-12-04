import { runProcess } from '@orca/process-host'
import { JOURNAL_DOMAIN_SCHEMA_VERSION } from './database/journal-domain-schema-version'
import {
  createJournalVacuumRun,
  removeJournalVacuumRun,
  type JournalVacuumRun
} from './database/journal-vacuum-artifacts'
import {
  JOURNAL_COMPACTION_V1_DONE,
  type JournalDatabaseLogicalRevision,
  type JournalDatabaseStatRevision
} from './database/journal-domain-vacuum-paths'
import { journalVacuumWorkerSource } from './database/journal-vacuum-worker-source'

const COPY_TIMEOUT_MS = 60 * 60_000

export type JournalVacuumWorkerOutcome =
  | {
      status: 'done'
      run: JournalVacuumRun
      compactSize: number
      changeCounter: number
      logicalRevision: JournalDatabaseLogicalRevision
    }
  | { status: 'stale'; reason: string }
  | { status: 'aborted' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readLogicalRevision(value: unknown): JournalDatabaseLogicalRevision | undefined {
  if (
    isRecord(value) &&
    typeof value.maxItemRowId === 'number' &&
    typeof value.maxRecordRowId === 'number' &&
    typeof value.maxChatRowId === 'number' &&
    typeof value.maxEventRowId === 'number' &&
    typeof value.maxMetaRowId === 'number'
  ) {
    return {
      maxItemRowId: value.maxItemRowId,
      maxRecordRowId: value.maxRecordRowId,
      maxChatRowId: value.maxChatRowId,
      maxEventRowId: value.maxEventRowId,
      maxMetaRowId: value.maxMetaRowId
    }
  }
  return undefined
}

/** The caller keeps the source quiescent. Temporary files stay within the parent-owned run. */
export async function runBackgroundJournalVacuumWorker(params: {
  sourcePath: string
  doneStamp: string
  expectedStatRevision: JournalDatabaseStatRevision
  signal: AbortSignal
  program?: string
}): Promise<JournalVacuumWorkerOutcome> {
  if (params.signal.aborted || process.platform === 'win32') {
    return { status: 'aborted' }
  }
  const run = await createJournalVacuumRun(params.sourcePath)
  let cleanupRequested = false
  let terminated = false
  let transferred = false
  const cleanup = () =>
    removeJournalVacuumRun(run).catch((error: unknown) => {
      console.warn('[agent-session-journal] Could not remove vacuum workspace', error)
    })
  try {
    const result = await runProcess({
      program: params.program ?? process.execPath,
      args: ['-e', journalVacuumWorkerSource],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SQLITE_TMPDIR: run.directory },
      input: JSON.stringify({
        sourcePath: params.sourcePath,
        compactPath: run.compactPath,
        parentPid: process.pid,
        doneKey: JOURNAL_COMPACTION_V1_DONE,
        doneStamp: params.doneStamp,
        expectedSchemaVersion: JOURNAL_DOMAIN_SCHEMA_VERSION,
        expectedStatRevision: params.expectedStatRevision
      }),
      timeoutMs: COPY_TIMEOUT_MS,
      maxOutputBytes: 8192,
      terminationBarrier: true,
      signal: params.signal,
      onChildTerminated: () => {
        terminated = true
        if (cleanupRequested) {
          void cleanup()
        }
      }
    })
    if (params.signal.aborted) {
      return { status: 'aborted' }
    }
    if (!terminated || result.timedOut || result.code !== 0 || result.outputTruncated) {
      throw new Error(`Journal vacuum worker ended (code ${result.code}, signal ${result.signal})`)
    }
    const parsed: unknown = JSON.parse(result.stdout.trim())
    if (isRecord(parsed)) {
      if (parsed.type === 'stale' && typeof parsed.reason === 'string') {
        return { status: 'stale', reason: parsed.reason }
      }
      if (parsed.type === 'error' && typeof parsed.message === 'string') {
        throw new Error(parsed.message)
      }
      const logicalRevision = readLogicalRevision(parsed.logicalRevision)
      if (
        parsed.type === 'done' &&
        typeof parsed.compactSize === 'number' &&
        Number.isSafeInteger(parsed.compactSize) &&
        parsed.compactSize > 0 &&
        typeof parsed.changeCounter === 'number' &&
        Number.isInteger(parsed.changeCounter) &&
        parsed.changeCounter >= 0 &&
        parsed.changeCounter <= 0xffffffff &&
        logicalRevision
      ) {
        transferred = true
        return {
          status: 'done',
          run,
          compactSize: parsed.compactSize,
          changeCounter: parsed.changeCounter,
          logicalRevision
        }
      }
    }
    throw new Error('Invalid journal vacuum worker result')
  } finally {
    if (!transferred) {
      if (terminated) {
        await cleanup()
      } else {
        cleanupRequested = true
      }
    }
  }
}
