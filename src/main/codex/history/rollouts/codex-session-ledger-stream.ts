import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { appendFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { CodexSessionBackfillSummary } from '../backfill/codex-session-backfill-types'
import type { LedgerRange } from './codex-session-ledger-cache'

const LEDGER_READ_CHUNK_BYTES = 64 * 1024

export function bufferSliceContains(
  buf: Buffer,
  start: number,
  end: number,
  needle: Buffer
): boolean {
  const needleLen = needle.length
  if (needleLen === 0) {
    return true
  }
  const limit = end - needleLen
  if (limit < start) {
    return false
  }
  const firstByte = needle[0]
  for (let i = start; i <= limit; i += 1) {
    if (buf[i] !== firstByte) {
      continue
    }
    let j = 1
    while (j < needleLen && buf[i + j] === needle[j]) {
      j += 1
    }
    if (j === needleLen) {
      return true
    }
  }
  return false
}

/** Stream growing ledgers in 64 KiB chunks to avoid whole-file reads and per-line promise churn. */
export async function forEachCodexSessionLedgerRecord(
  filePath: string,
  onRecord: (record: Record<string, unknown>) => void,
  options: {
    range?: LedgerRange
    throwOnReadFailure?: boolean
    shouldParseLine?: (raw: string) => boolean
    shouldParseBuffer?: (buf: Buffer, start: number, end: number) => boolean
    /** Optional zero-alloc buffer consumer; return true when handled to skip toString + JSON.parse. */
    onLineBuffer?: (buf: Buffer, start: number, end: number) => boolean
  } = {}
): Promise<void> {
  const { shouldParseLine, shouldParseBuffer, onLineBuffer, range } = options
  if (range && range.start === range.end) {
    return
  }
  const stream = range
    ? range.handle.createReadStream({
        start: range.start,
        end: range.end - 1,
        autoClose: false,
        highWaterMark: LEDGER_READ_CHUNK_BYTES
      })
    : createReadStream(filePath, { highWaterMark: LEDGER_READ_CHUNK_BYTES })
  const remainderChunks: Buffer[] = []
  try {
    for await (const rawChunk of stream) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk)
      let start = 0
      while (start < chunk.length) {
        const newlineIndex = chunk.indexOf(0x0a, start)
        if (newlineIndex === -1) {
          remainderChunks.push(chunk.subarray(start))
          break
        }
        if (remainderChunks.length > 0) {
          if (newlineIndex > start) {
            remainderChunks.push(chunk.subarray(start, newlineIndex))
          }
          const lineBuf =
            remainderChunks.length === 1 ? remainderChunks[0] : Buffer.concat(remainderChunks)
          remainderChunks.length = 0
          emitLedgerLineBuffer(
            lineBuf,
            0,
            lineBuf.length,
            onRecord,
            shouldParseBuffer,
            shouldParseLine,
            onLineBuffer
          )
        } else if (newlineIndex > start) {
          emitLedgerLineBuffer(
            chunk,
            start,
            newlineIndex,
            onRecord,
            shouldParseBuffer,
            shouldParseLine,
            onLineBuffer
          )
        }
        start = newlineIndex + 1
      }
    }
    if (range && (stream.bytesRead !== range.end - range.start || remainderChunks.length)) {
      throw new Error('Incomplete ledger range')
    }
    if (remainderChunks.length > 0) {
      const lineBuf =
        remainderChunks.length === 1 ? remainderChunks[0] : Buffer.concat(remainderChunks)
      emitLedgerLineBuffer(
        lineBuf,
        0,
        lineBuf.length,
        onRecord,
        shouldParseBuffer,
        shouldParseLine,
        onLineBuffer
      )
    }
  } catch (error) {
    if (range || (options.throwOnReadFailure && !isNotFoundError(error))) {
      // Unreadable healing queues cannot count as empty and certify sessions as complete.
      throw error
    }
  } finally {
    stream.destroy()
  }
}

function emitLedgerLineBuffer(
  buf: Buffer,
  start: number,
  end: number,
  onRecord: (record: Record<string, unknown>) => void,
  shouldParseBuffer?: (buf: Buffer, start: number, end: number) => boolean,
  shouldParseLine?: (raw: string) => boolean,
  onLineBuffer?: (buf: Buffer, start: number, end: number) => boolean
): void {
  if (end <= start || (end - start === 1 && buf[start] === 0x0d)) {
    return
  }
  if (shouldParseBuffer && !shouldParseBuffer(buf, start, end)) {
    return
  }
  if (onLineBuffer && onLineBuffer(buf, start, end)) {
    return
  }
  const raw = buf.toString('utf-8', start, end)
  if (shouldParseLine && !shouldParseLine(raw)) {
    return
  }
  const record = parseLedgerRecord(raw)
  if (record) {
    onRecord(record)
  }
}

function parseLedgerRecord(raw: string): Record<string, unknown> | null {
  if (raw.length === 0 || (raw.length === 1 && raw.charCodeAt(0) === 13)) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function isNotFoundError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

// Shared by legacy resume and backfill without importing the backfill audit reader.
export type CodexSessionBackfillAuditWriter = (record: Record<string, unknown>) => Promise<boolean>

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
