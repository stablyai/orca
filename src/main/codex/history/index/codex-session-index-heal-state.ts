import { readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  createNormalizedPathInsideOrEqualMatcher,
  normalizeRuntimePathForComparison
} from '../../../../shared/file-access/cross-platform-path'
import { isTransientSqliteContention } from '../../../sqlite/sqlite-read-failure'
import {
  isCodexAppServerUnsupportedError,
  type CodexAppServerRpc
} from '../../app-server/codex-app-server-session'
import { parseCodexRolloutThreadId } from '../rollouts/codex-rollout-thread-id'
import {
  bufferSliceContains,
  forEachCodexSessionLedgerRecord
} from '../rollouts/codex-session-ledger-stream'
import {
  bufferSliceEquals,
  createFlatJsonFieldSlot,
  scanFlatJsonObjectBuffer
} from '../rollouts/flat-json-object-buffer-scan'
import { readProcessedHealThreads } from './codex-session-index-heal-ledger-read'
import {
  HEAL_FAILED_THREAD_RETRY_INTERVAL_MS,
  HEAL_UNSUPPORTED_RETRY_INTERVAL_MS
} from './codex-session-index-heal-retry-state'

const UNICODE_ESCAPE_BYTES = Buffer.from('\\u')
const TARGET_BYTES = Buffer.from('target')
const HARDLINK_BYTES = Buffer.from('hardlink')
const COPY_BYTES = Buffer.from('copy')
const EXISTING_BYTES = Buffer.from('existing')

const CODEX_SESSION_INDEX_HEAL_VERSION = 3

type LegacyHealPaths = {
  auditLogPath: string
  systemSessionsRoot: string
  healLedgerPath: string
  healMarkerPath: string
}

export type CodexSessionIndexHealPaths = { systemSessionsRoot: string; healStatePath: string }
export type HealLedgerOutcome = 'healed' | 'missing' | 'failed'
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

export type PendingHealThread = { threadId: string; rolloutStamp: string; rolloutPath?: string }
export async function readPendingLegacyHealThreads(
  paths: CodexSessionIndexHealPaths,
  settledAuditBytes: number | undefined,
  now: number
): Promise<{
  pending: PendingHealThread[]
  settledAuditBytes(failed: Readonly<Record<string, unknown>>): number | undefined
} | null> {
  const stateDir = dirname(paths.healStatePath)
  const legacyPaths: LegacyHealPaths = {
    auditLogPath: join(stateDir, 'audit.jsonl'),
    systemSessionsRoot: paths.systemSessionsRoot,
    healLedgerPath: join(stateDir, 'index-heal-ledger.jsonl'),
    healMarkerPath: join(stateDir, 'index-heal-complete.json')
  }
  try {
    const auditBytes = await readAuditLogSize(legacyPaths.auditLogPath)
    if (
      auditBytes === 0 ||
      auditBytes === settledAuditBytes ||
      (await isHealMarkerCurrent(legacyPaths, auditBytes, now))
    ) {
      return null
    }
    const pending = await collectPendingHealThreads(legacyPaths)
    return {
      pending,
      settledAuditBytes: (failed) =>
        pending.every(({ threadId }) => failed[threadId] === undefined)
          ? auditBytes
          : settledAuditBytes
    }
  } catch (error) {
    console.warn('[codex-session-index-heal] Failed to read legacy audit:', error)
    return null
  }
}

async function collectPendingHealThreads(paths: LegacyHealPaths): Promise<PendingHealThread[]> {
  const processed = await readProcessedHealThreads(
    paths.healLedgerPath,
    paths.systemSessionsRoot,
    CODEX_SESSION_INDEX_HEAL_VERSION
  )
  const pendingByThreadId = new Map<string, PendingHealThread>()
  const isInsideSessionsRoot = createNormalizedPathInsideOrEqualMatcher(paths.systemSessionsRoot)
  const handleAuditEntry = (target: string, auditRecordId: string | null): void => {
    // The audit spans custom homes; only index rollouts in this invocation's target.
    if (!isInsideSessionsRoot(normalizeRuntimePathForComparison(target))) {
      return
    }
    const rollout = parseCodexRolloutThreadId(target)
    if (!rollout) {
      return
    }
    const { threadId } = rollout
    if (
      auditRecordId
        ? processed.healedAuditRecords.has(`${threadId}\0${auditRecordId}`) ||
          processed.missingAuditRecords.has(`${threadId}\0${auditRecordId}`)
        : processed.legacyHealedThreadIds.has(threadId) ||
          processed.legacyMissingThreadIds.has(threadId)
    ) {
      // A newer processed publication displaces any older pending event for this thread.
      pendingByThreadId.delete(threadId)
      return
    }
    pendingByThreadId.set(threadId, {
      threadId,
      rolloutStamp: rollout.rolloutStamp,
      rolloutPath: target
    })
  }
  const slots = [
    createFlatJsonFieldSlot('action'),
    createFlatJsonFieldSlot('target'),
    createFlatJsonFieldSlot('recordId')
  ] as const
  const [actionSlot, targetSlot, recordIdSlot] = slots
  const isHealActionBytes = (buf: Buffer, s: number, e: number): boolean =>
    bufferSliceEquals(buf, s, e, EXISTING_BYTES) ||
    bufferSliceEquals(buf, s, e, HARDLINK_BYTES) ||
    bufferSliceEquals(buf, s, e, COPY_BYTES)
  await forEachCodexSessionLedgerRecord(
    paths.auditLogPath,
    (line) => {
      if (
        (line.action === 'hardlink' || line.action === 'copy' || line.action === 'existing') &&
        typeof line.target === 'string'
      ) {
        handleAuditEntry(line.target, typeof line.recordId === 'string' ? line.recordId : null)
      }
    },
    {
      throwOnReadFailure: true,
      shouldParseBuffer: (buf, start, end) =>
        (bufferSliceContains(buf, start, end, TARGET_BYTES) &&
          (bufferSliceContains(buf, start, end, EXISTING_BYTES) ||
            bufferSliceContains(buf, start, end, HARDLINK_BYTES) ||
            bufferSliceContains(buf, start, end, COPY_BYTES))) ||
        bufferSliceContains(buf, start, end, UNICODE_ESCAPE_BYTES),
      onLineBuffer: (buf, start, end) => {
        if (!scanFlatJsonObjectBuffer(buf, start, end, slots)) {
          return false
        }
        if (
          actionSlot.isString &&
          targetSlot.isString &&
          isHealActionBytes(buf, actionSlot.valueStart, actionSlot.valueEnd)
        ) {
          handleAuditEntry(
            buf.toString('utf-8', targetSlot.valueStart, targetSlot.valueEnd),
            recordIdSlot.isString
              ? buf.toString('utf-8', recordIdSlot.valueStart, recordIdSlot.valueEnd)
              : null
          )
        }
        return true
      }
    }
  )
  return [...pendingByThreadId.values()]
}

async function readAuditLogSize(auditLogPath: string): Promise<number> {
  try {
    return (await stat(auditLogPath)).size
  } catch (error) {
    if (!isNotFoundError(error)) {
      throw error
    }
    return 0
  }
}

function isNotFoundError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

async function isHealMarkerCurrent(
  paths: LegacyHealPaths,
  auditBytes: number,
  now: number
): Promise<boolean> {
  try {
    const parsed: unknown = JSON.parse(await readFile(paths.healMarkerPath, 'utf-8'))
    if (!isRecord(parsed)) {
      return false
    }
    // Normalize Windows path spellings to avoid repeating a heal for the same target.
    if (
      parsed.version !== CODEX_SESSION_INDEX_HEAL_VERSION ||
      typeof parsed.systemSessionsRoot !== 'string' ||
      normalizeRuntimePathForComparison(parsed.systemSessionsRoot) !==
        normalizeRuntimePathForComparison(paths.systemSessionsRoot)
    ) {
      return false
    }
    if (typeof parsed.unsupportedAt === 'number') {
      return now - parsed.unsupportedAt < HEAL_UNSUPPORTED_RETRY_INTERVAL_MS
    }
    if (typeof parsed.retryableFailureAt === 'number') {
      // Throttle bad-rollout retries to avoid an app-server spawn on every launch.
      return (
        parsed.auditBytes === auditBytes &&
        now - parsed.retryableFailureAt < HEAL_FAILED_THREAD_RETRY_INTERVAL_MS
      )
    }
    // The append-only audit changes size when new sessions are published.
    return parsed.auditBytes === auditBytes
  } catch {
    return false
  }
}

export async function readCodexThreadForIndexHeal(
  rpc: CodexAppServerRpc,
  threadId: string,
  timeoutMs: number
): Promise<HealLedgerOutcome> {
  try {
    await rpc.request('thread/read', { threadId }, { timeoutMs })
    return 'healed'
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // Transport errors, unsupported RPC and SQLite contention leave this read unreported for retry.
    if (
      isCodexAppServerUnsupportedError(error) ||
      !message.startsWith('codex app-server thread/read failed') ||
      isTransientSqliteContention(message)
    ) {
      throw error
    }
    return /no rollout found/i.test(message) ? 'missing' : 'failed'
  }
}
