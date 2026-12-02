import { readdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { JOURNAL_DOMAIN_SCHEMA_VERSION } from './database/journal-domain-migrations'
import {
  JOURNAL_COMPACTION_V1_DONE,
  JOURNAL_RETIRED_COMPACT_PREFIX,
  type JournalDatabaseLogicalRevision,
  type JournalDatabaseStatRevision
} from './database/journal-domain-vacuum-paths'
import { journalVacuumWorkerSource } from './database/journal-vacuum-worker-source'

export type JournalVacuumWorkerOutcome =
  | {
      status: 'done'
      compactPath: string
      compactSize: number
      changeCounter: number
      logicalRevision: JournalDatabaseLogicalRevision
      durationMs: number
    }
  | { status: 'stale'; reason: string }
  | { status: 'aborted' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseLogicalRevision(value: unknown): JournalDatabaseLogicalRevision | null {
  if (
    !isRecord(value) ||
    typeof value.maxItemRowId !== 'number' ||
    typeof value.maxRecordRowId !== 'number' ||
    typeof value.maxChatRowId !== 'number' ||
    typeof value.maxEventRowId !== 'number' ||
    typeof value.maxMetaRowId !== 'number'
  ) {
    return null
  }
  return {
    maxItemRowId: value.maxItemRowId,
    maxRecordRowId: value.maxRecordRowId,
    maxChatRowId: value.maxChatRowId,
    maxEventRowId: value.maxEventRowId,
    maxMetaRowId: value.maxMetaRowId
  }
}

export async function removeDatabaseWithSidecarsAsync(path: string): Promise<void> {
  await Promise.allSettled(
    (['', '-wal', '-shm', '-journal'] as const).map((suffix) =>
      rm(`${path}${suffix}`, { force: true })
    )
  )
}

/** Removes any temp DB + sidecars created by this parent's `runId` after confirmed child exit. */
async function removeCompactionRunArtifactsAsync(
  compactDir: string,
  parentPid: number,
  runId: number
): Promise<void> {
  try {
    const entries = await readdir(compactDir)
    const pattern = new RegExp(
      `^\\.journal-domain-compact-[1-9][0-9]*-${parentPid}-${runId}\\.db(?:-wal|-shm|-journal)?$`
    )
    await Promise.allSettled(
      entries
        .filter((name) => pattern.test(name))
        .map((name) => rm(join(compactDir, name), { force: true }))
    )
  } catch {
    /* Temp directory may already have been removed during teardown. */
  }
}

/** Asynchronously unlinks retired pre-swap database copies off the startup critical path. */
export async function removeRetiredCompactionFilesAsync(directory: string): Promise<void> {
  try {
    const entries = await readdir(directory)
    await Promise.allSettled(
      entries
        .filter((name) => name.startsWith(JOURNAL_RETIRED_COMPACT_PREFIX) && name.endsWith('.db'))
        .map((name) => rm(join(directory, name), { force: true }))
    )
  } catch {
    /* Best-effort post-open cleanup; retried on the next launch if directory is busy. */
  }
}

/**
 * Runs a read-only `VACUUM INTO` + verification in a low-priority killable child process via
 * `@orca/process-host`. Aborting terminates the child immediately and deletes its temp files
 * after confirmed child exit so live writes and shutdown never leak disk space or wait on SQLite.
 */
export async function runBackgroundJournalVacuumWorker(params: {
  sourcePath: string
  runId: number
  doneStamp: string
  expectedStatRevision: JournalDatabaseStatRevision
  signal: AbortSignal
  program?: string
}): Promise<JournalVacuumWorkerOutcome> {
  if (params.signal.aborted) {
    return { status: 'aborted' }
  }
  const compactDir = dirname(params.sourcePath)
  const parentPid = process.pid
  let result
  try {
    result = await runProcess({
      program: params.program ?? process.execPath,
      args: ['-e', journalVacuumWorkerSource],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      input: JSON.stringify({
        sourcePath: params.sourcePath,
        compactDir,
        runId: params.runId,
        parentPid,
        doneKey: JOURNAL_COMPACTION_V1_DONE,
        doneStamp: params.doneStamp,
        expectedSchemaVersion: JOURNAL_DOMAIN_SCHEMA_VERSION,
        expectedStatRevision: params.expectedStatRevision
      }),
      timeoutMs: null,
      maxOutputBytes: 64 * 1024,
      terminationBarrier: true,
      signal: params.signal
    })
  } catch (error) {
    await removeCompactionRunArtifactsAsync(compactDir, parentPid, params.runId)
    throw error
  }
  if (params.signal.aborted) {
    await removeCompactionRunArtifactsAsync(compactDir, parentPid, params.runId)
    return { status: 'aborted' }
  }
  const trimmed = result.stdout.trim()
  if (trimmed.length > 0) {
    const line = trimmed.split('\n').at(-1) ?? ''
    const parsed: unknown = JSON.parse(line)
    if (isRecord(parsed)) {
      if (
        parsed.type === 'done' &&
        typeof parsed.compactPath === 'string' &&
        typeof parsed.compactSize === 'number' &&
        typeof parsed.changeCounter === 'number' &&
        typeof parsed.durationMs === 'number'
      ) {
        const logicalRevision = parseLogicalRevision(parsed.logicalRevision)
        if (logicalRevision) {
          return {
            status: 'done',
            compactPath: parsed.compactPath,
            compactSize: parsed.compactSize,
            changeCounter: parsed.changeCounter,
            logicalRevision,
            durationMs: parsed.durationMs
          }
        }
      }
      if (parsed.type === 'stale' && typeof parsed.reason === 'string') {
        await removeCompactionRunArtifactsAsync(compactDir, parentPid, params.runId)
        return { status: 'stale', reason: parsed.reason }
      }
      if (parsed.type === 'error' && typeof parsed.message === 'string') {
        await removeCompactionRunArtifactsAsync(compactDir, parentPid, params.runId)
        throw new Error(parsed.message)
      }
    }
  }
  await removeCompactionRunArtifactsAsync(compactDir, parentPid, params.runId)
  const detail = result.stderr.trim() ? `: ${result.stderr.trim()}` : ''
  throw new Error(
    `background journal vacuum worker exited unexpectedly (code=${result.code}, signal=${result.signal})${detail}`
  )
}
