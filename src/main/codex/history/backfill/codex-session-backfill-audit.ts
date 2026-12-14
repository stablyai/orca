import { createHash, randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { appendFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import {
  bufferSliceContains,
  forEachCodexSessionLedgerRecord
} from '../rollouts/codex-session-ledger-stream'
import {
  bufferSliceEquals,
  createFlatJsonFieldSlot,
  scanFlatJsonObjectBuffer
} from '../rollouts/flat-json-object-buffer-scan'
import {
  auditCoverageCache,
  type LedgerLease,
  type LedgerRange
} from '../rollouts/codex-session-ledger-cache'
import type { CodexSessionBackfillSummary } from './codex-session-backfill-types'

const UNICODE_ESCAPE_BYTES = Buffer.from('\\u')
const FILE_EVENT_ID_BYTES = Buffer.from('fileEventId')
const DIAGNOSTIC_EVENT_ID_BYTES = Buffer.from('diagnosticEventId')
const RUN_SUMMARY_BYTES = Buffer.from('run-summary')
const HARDLINK_BYTES = Buffer.from('hardlink')
const COPY_BYTES = Buffer.from('copy')
const EXISTING_BYTES = Buffer.from('existing')
const COPY_UNSUPPORTED_BYTES = Buffer.from('copy-unsupported')
const FAILED_BYTES = Buffer.from('failed')

export type CodexSessionBackfillAuditWriter = (record: Record<string, unknown>) => Promise<boolean>

export type CodexSessionBackfillAuditCoverage = {
  fileEventIds: Set<string>
  diagnosticEventIds: Set<string>
  hasRunSummary: boolean
}

const HEAL_AUDIT_ACTIONS = new Set(['hardlink', 'copy', 'existing'])
const DIAGNOSTIC_AUDIT_ACTIONS = new Set(['copy-unsupported', 'failed'])

export function createCodexSessionBackfillAuditWriter(
  auditLogPath: string
): CodexSessionBackfillAuditWriter {
  const append = createCodexSessionAuditAppender(auditLogPath)
  return (record) => append(serializeCodexSessionAuditRecord(record))
}

export function serializeCodexSessionAuditRecord(record: Record<string, unknown>): string {
  // Leading newlines isolate torn tails. Retry the same publication ID.
  return `\n${JSON.stringify({ at: new Date().toISOString(), ...record, recordId: randomUUID() })}\n`
}

export function createCodexSessionAuditAppender(auditLogPath: string) {
  let auditDirectoryReady: Promise<string | undefined> | undefined
  const appendRecord = async (serializedRecord: string): Promise<void> => {
    auditDirectoryReady ??= mkdir(dirname(auditLogPath), { recursive: true }).catch(
      (error: unknown) => {
        auditDirectoryReady = undefined
        throw error
      }
    )
    await auditDirectoryReady
    await appendFile(auditLogPath, serializedRecord, { encoding: 'utf-8' })
  }
  return async (serializedRecord: string): Promise<boolean> => {
    try {
      await appendRecord(serializedRecord)
      return true
    } catch {
      // This ledger queues healing; retry transient writes so sessions are not omitted.
    }
    try {
      await appendRecord(serializedRecord)
      return true
    } catch (error) {
      // Published files may already be in use, so ledger failures cannot roll them back.
      console.warn('[codex-session-backfill] Failed to append audit record:', error)
      return false
    }
  }
}

export async function readCodexSessionBackfillAuditCoverage(
  auditLogPath: string
): Promise<LedgerLease<CodexSessionBackfillAuditCoverage>> {
  return auditCoverageCache.read([auditLogPath], '', (previous, ranges) =>
    foldCoverage(auditLogPath, previous, ranges?.[0])
  )
}

async function foldCoverage(
  auditLogPath: string,
  previous?: CodexSessionBackfillAuditCoverage,
  range?: LedgerRange
): Promise<CodexSessionBackfillAuditCoverage> {
  const coverage = previous ?? {
    fileEventIds: new Set<string>(),
    diagnosticEventIds: new Set<string>(),
    hasRunSummary: false
  }
  const actionSlot = createFlatJsonFieldSlot('action')
  const fileEventIdSlot = createFlatJsonFieldSlot('fileEventId')
  const diagnosticEventIdSlot = createFlatJsonFieldSlot('diagnosticEventId')
  const slots = [actionSlot, fileEventIdSlot, diagnosticEventIdSlot] as const
  await forEachCodexSessionLedgerRecord(
    auditLogPath,
    (record) => {
      coverage.hasRunSummary ||= record.action === 'run-summary'
      if (
        typeof record.action === 'string' &&
        HEAL_AUDIT_ACTIONS.has(record.action) &&
        typeof record.fileEventId === 'string'
      ) {
        coverage.fileEventIds.add(record.fileEventId)
      }
      if (
        typeof record.action === 'string' &&
        DIAGNOSTIC_AUDIT_ACTIONS.has(record.action) &&
        typeof record.diagnosticEventId === 'string'
      ) {
        coverage.diagnosticEventIds.add(record.diagnosticEventId)
      }
    },
    {
      range,
      throwOnReadFailure: true,
      shouldParseBuffer: (buf, start, end) =>
        bufferSliceContains(buf, start, end, FILE_EVENT_ID_BYTES) ||
        bufferSliceContains(buf, start, end, DIAGNOSTIC_EVENT_ID_BYTES) ||
        bufferSliceContains(buf, start, end, RUN_SUMMARY_BYTES) ||
        bufferSliceContains(buf, start, end, UNICODE_ESCAPE_BYTES),
      onLineBuffer: (buf, start, end) => {
        if (!scanFlatJsonObjectBuffer(buf, start, end, slots)) {
          return false
        }
        if (!actionSlot.isString) {
          return true
        }
        const aStart = actionSlot.valueStart
        const aEnd = actionSlot.valueEnd
        if (bufferSliceEquals(buf, aStart, aEnd, RUN_SUMMARY_BYTES)) {
          coverage.hasRunSummary = true
        } else if (
          fileEventIdSlot.isString &&
          (bufferSliceEquals(buf, aStart, aEnd, EXISTING_BYTES) ||
            bufferSliceEquals(buf, aStart, aEnd, HARDLINK_BYTES) ||
            bufferSliceEquals(buf, aStart, aEnd, COPY_BYTES))
        ) {
          coverage.fileEventIds.add(
            buf.toString('utf-8', fileEventIdSlot.valueStart, fileEventIdSlot.valueEnd)
          )
        } else if (
          diagnosticEventIdSlot.isString &&
          (bufferSliceEquals(buf, aStart, aEnd, COPY_UNSUPPORTED_BYTES) ||
            bufferSliceEquals(buf, aStart, aEnd, FAILED_BYTES))
        ) {
          coverage.diagnosticEventIds.add(
            buf.toString('utf-8', diagnosticEventIdSlot.valueStart, diagnosticEventIdSlot.valueEnd)
          )
        }
        return true
      }
    }
  )
  return coverage
}

export function createCodexSessionBackfillFileEventId(targetPath: string, stat: Stats): string {
  const fileIdentity = [
    stat.dev,
    stat.ino,
    stat.birthtimeMs,
    stat.size,
    stat.mtimeMs,
    stat.ctimeMs
  ].join('\0')
  return createHash('sha256')
    .update(normalizeRuntimePathForComparison(targetPath))
    .update('\0')
    .update(fileIdentity)
    .digest('hex')
}

export function createCodexSessionBackfillDiagnosticEventId(args: {
  action: 'copy-unsupported' | 'failed'
  source: string
  target: string
  sourceStat: Stats | null
  errorCode?: string
  linkErrorCode?: string
}): string {
  const sourceIdentity = args.sourceStat
    ? [
        args.sourceStat.dev,
        args.sourceStat.ino,
        args.sourceStat.birthtimeMs,
        args.sourceStat.size,
        args.sourceStat.mtimeMs,
        args.sourceStat.ctimeMs
      ].join('\0')
    : 'unavailable'
  return createHash('sha256')
    .update(args.action)
    .update('\0')
    .update(normalizeRuntimePathForComparison(args.source))
    .update('\0')
    .update(normalizeRuntimePathForComparison(args.target))
    .update('\0')
    .update(sourceIdentity)
    .update('\0')
    .update(args.errorCode ?? '')
    .update('\0')
    .update(args.linkErrorCode ?? '')
    .digest('hex')
}

export function describeCodexSessionBackfillErrorCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' && code
    ? code
    : error instanceof Error
      ? error.name
      : typeof error
}

export async function appendCodexSessionHealAuditRecord(
  writer: CodexSessionBackfillAuditWriter,
  summary: CodexSessionBackfillSummary,
  record: Record<string, unknown>
): Promise<boolean> {
  const appended = await writer(record)
  if (!appended) {
    summary.failedHealAuditRecords += 1
  }
  return appended
}
