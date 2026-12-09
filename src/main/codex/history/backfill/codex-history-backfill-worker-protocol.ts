import { randomUUID } from 'node:crypto'
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import {
  getCodexSessionBackfillStateDirPath,
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import {
  buildCodexSessionBackfillMarkerPayload,
  captureCodexSessionBackfillMarkerGeneration
} from './codex-session-backfill-marker'
import type {
  CodexSessionBackfillMarkerCommit,
  CodexSessionBackfillPaths,
  CodexSessionBackfillSummary
} from './codex-session-backfill-types'

const WORKER_FILENAME = 'codex-history-backfill-worker-entry.js'
const MAX_KNOWN_INTERNAL_THREADS = 50_000

const knownInternalThreadIds = new Set<string>()
let cachedWorkerEntry: string | URL | null = null

export type CodexHistoryBackfillWorkerHealInvocation = {
  command: string
  args: string[]
  cliPath: string | null
  env?: Record<string, string>
}

export type CodexHistoryBackfillWorkerAppEnv = {
  isPackaged: boolean
  appPath: string
  userDataPath: string
}

export type CodexHistoryBackfillWorkerInput = {
  paths: CodexSessionBackfillPaths
  boundedScan?: boolean
  fullScanRequired?: boolean
  ignoreCompletionMarker?: boolean
  retainPendingScanDates?: boolean
  healInvocation: CodexHistoryBackfillWorkerHealInvocation
  sqliteHomeEnv: string | null
  wslDistroBlocked: boolean
  appEnv: CodexHistoryBackfillWorkerAppEnv | null
  knownInternalThreadIds: string[]
}

export type CodexHistoryBackfillWorkerReply =
  | { type: 'progress' }
  | {
      type: 'done'
      ok: true
      summary: CodexSessionBackfillSummary | null
      markerCommit: CodexSessionBackfillMarkerCommit | null
      discoveredInternalThreadIds: string[]
    }
  | { type: 'done'; ok: false; error: string; discoveredInternalThreadIds: string[] }

export type CodexHistoryBackfillMainMessage = { type: 'stop' }

export function isWorkerReply(value: unknown): value is CodexHistoryBackfillWorkerReply {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'type' in value &&
    (value.type === 'progress' || value.type === 'done')
  )
}

export function getKnownInternalThreadIdsSnapshot(): string[] {
  return [...knownInternalThreadIds]
}

export function clearKnownInternalThreadIds(): void {
  knownInternalThreadIds.clear()
}

export function mergeKnownInternalThreadIds(discovered: readonly string[] | undefined): void {
  if (!discovered) {
    return
  }
  for (const threadId of discovered) {
    if (knownInternalThreadIds.has(threadId)) {
      continue
    }
    if (knownInternalThreadIds.size >= MAX_KNOWN_INTERNAL_THREADS) {
      const oldest = knownInternalThreadIds.values().next().value
      if (oldest !== undefined) {
        knownInternalThreadIds.delete(oldest)
      }
    }
    knownInternalThreadIds.add(threadId)
  }
}

export function resolveBackfillPathsPure(
  systemCodexHomePathOverride?: string
): CodexSessionBackfillPaths {
  return {
    managedSessionsRoot: join(resolveOrcaManagedCodexHomePath(), 'sessions'),
    systemSessionsRoot: join(systemCodexHomePathOverride || getSystemCodexHomePath(), 'sessions'),
    markerPath: join(getCodexSessionBackfillStateDirPath(), 'backfill-complete.json')
  }
}

export async function resolveBackfillWorkerEntry(): Promise<string | URL> {
  if (cachedWorkerEntry !== null) {
    return cachedWorkerEntry
  }
  const compiled = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    WORKER_FILENAME
  )
  for (const candidate of [compiled, join(dirname(compiled), '..', WORKER_FILENAME)]) {
    try {
      await access(candidate)
      cachedWorkerEntry = candidate
      return candidate
    } catch {
      // Try next compiled layout, then fall back to TS entry in tests.
    }
  }
  cachedWorkerEntry = new URL('./codex-history-backfill-worker-entry.ts', import.meta.url)
  return cachedWorkerEntry
}

/** Async main-process marker commit: never clears launch debt if an invalidation races with read or rename. */
export async function commitCodexSessionBackfillMarkerAsync(
  markerPath: string,
  systemSessionsRoot: string,
  summary: CodexSessionBackfillSummary,
  expectedGeneration: number,
  commit: CodexSessionBackfillMarkerCommit
): Promise<boolean> {
  const generationBeforeRead = captureCodexSessionBackfillMarkerGeneration()
  const rawText = await readFile(markerPath, 'utf-8').catch(() => null)
  if (captureCodexSessionBackfillMarkerGeneration() !== generationBeforeRead) {
    return false
  }
  const payload = buildCodexSessionBackfillMarkerPayload(
    rawText,
    systemSessionsRoot,
    summary,
    expectedGeneration === generationBeforeRead,
    commit
  )
  const tmpPath = `${markerPath}.${process.pid}.${randomUUID()}.tmp`
  try {
    await mkdir(dirname(markerPath), { recursive: true })
    await writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8')
    if (captureCodexSessionBackfillMarkerGeneration() !== generationBeforeRead) {
      await rm(tmpPath, { force: true }).catch(() => undefined)
      return false
    }
    await rename(tmpPath, markerPath)
    if (captureCodexSessionBackfillMarkerGeneration() !== generationBeforeRead) {
      // A sync launch invalidation raced with rename; remove the marker so the next pass walks all.
      await rm(markerPath, { force: true }).catch(() => undefined)
      return false
    }
    return true
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined)
    console.warn('[codex-session-backfill] Failed to write backfill marker:', error)
    return false
  }
}
