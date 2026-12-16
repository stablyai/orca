import { parseCodexRolloutThreadId } from '../../../codex/history/rollouts/codex-rollout-thread-id'
import { createHash } from 'node:crypto'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { extractString } from '../../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { sessionIdFromFileName } from '../../../ai-vault/parsing/session-scanner-accumulator'
import { codexHistorySources, codexPhysicalRolloutId } from './codex-rollout-history-source'
import {
  CODEX_ROLLOUT_MAX_BYTES_ERROR,
  readCodexRolloutBytes
} from './codex-rollout-history-stream'
import { splitTranscriptStreamLines } from '../../transcript-streaming/transcript-stream-lines'
import { isCodexVisibleHistoryRecord } from '../../transcript-decoding/transcript-line-decoders-codex'
import { transcriptFallbackId } from '../../transcript-streaming/transcript-fallback-id'

export const CODEX_LOCAL_HISTORY_MAX_RECORDS_ERROR = 'codex-local-history-max-records'
export const CODEX_LOCAL_HISTORY_MALFORMED_ERROR = 'codex-local-history-malformed'
export const CODEX_LOCAL_HISTORY_UNTERMINATED_ERROR = 'codex-local-history-unterminated'

type HistoryPosition = {
  thread_id: string
  end_ordinal_exclusive: number
  end_byte_offset: number
}

type HistorySegment = {
  path: string
  rolloutId: string
  buffered?: { line: string; byteLength: number; terminated: boolean }[]
  headerDigest: string | null
  paginated: boolean
  start: number
  end?: HistoryPosition
}

export type CodexHistoryRecord = {
  record: Record<string, unknown> | null
  segmentId: string
  paginated: boolean
  ordinal: number
  offset: number
  selected: boolean
  recordId: string
}

/** Resolve physical prefixes only; logical fork parents can describe standalone copied files. */
export async function readCodexLocalHistory(input: {
  filePath: string
  roots?: readonly string[]
  signal?: AbortSignal
  assertCurrent?: () => void
  maxBytes?: number
  maxRecords?: number
  strictLines?: boolean
  onParent?: () => void
  visitRecord?: (record: CodexHistoryRecord) => void
  visit: (line: string, fallbackId: string, selected: boolean, recordId?: string) => void
}): Promise<number> {
  const { signal, assertCurrent, maxBytes, maxRecords, strictLines } = input
  const check = () => {
    signal?.throwIfAborted()
    assertCurrent?.()
  }
  check()
  const sources = await codexHistorySources(input.filePath, input.roots, signal, check, strictLines)
  const seen = new Set<string>()
  const segments: HistorySegment[] = []
  let remaining = maxBytes
  let records = 0
  let path = sources.path
  let end: HistoryPosition | undefined
  for (;;) {
    check()
    const rolloutId = codexPhysicalRolloutId(path) ?? sessionIdFromFileName(path)
    if (seen.has(path) || seen.has(rolloutId)) {
      throw new Error('The conversation history lineage is invalid.')
    }
    seen.add(path)
    seen.add(rolloutId)
    if (end && rolloutId !== end.thread_id.toLowerCase()) {
      throw new Error('The conversation history source identity is invalid.')
    }
    let header: string | null = null
    // Strict reads retain one bounded snapshot, so discovering parents never rereads a prefix.
    const buffered: HistorySegment['buffered'] =
      strictLines && remaining !== undefined ? [] : undefined
    for await (const raw of lines(path, end, signal, remaining)) {
      check()
      if (raw.line.trim()) {
        header ??= raw.line
        if (!buffered) {
          break
        }
      }
      if (buffered && remaining !== undefined && raw.byteLength > 0) {
        if (++records > (maxRecords ?? Infinity)) {
          throw new Error(CODEX_LOCAL_HISTORY_MAX_RECORDS_ERROR)
        }
        remaining -= raw.byteLength
        buffered.push(raw)
      }
    }
    const record = header ? parseJsonObject(header) : null
    const metadata = record?.type === 'session_meta' ? asRecord(record.payload) : null
    const paginated = metadata?.history_mode === 'paginated'
    const base = metadata?.history_base == null ? undefined : historyPosition(metadata.history_base)
    if (
      strictLines &&
      (!paginated ||
        !metadata?.id ||
        extractString(metadata.id)?.toLowerCase() !== parseCodexRolloutThreadId(path)?.threadId)
    ) {
      throw new Error(CODEX_LOCAL_HISTORY_MALFORMED_ERROR)
    }
    if ((end || base) && !paginated) {
      throw new Error('The conversation history source is not paginated.')
    }
    segments.push({
      path,
      rolloutId,
      buffered,
      headerDigest: header === null ? null : digestHeader(header),
      paginated,
      start: base?.end_ordinal_exclusive ?? 0,
      end
    })
    if (!base) {
      break
    }
    if (
      remaining !== undefined &&
      (segments.length >= 32 ||
        base.end_byte_offset > remaining ||
        records + base.end_ordinal_exclusive > (maxRecords ?? Infinity))
    ) {
      throw new Error(CODEX_ROLLOUT_MAX_BYTES_ERROR)
    }
    input.onParent?.()
    path = await sources.resolve(base.thread_id)
    end = base
  }
  let bytes = 0
  for (const segment of segments.toReversed()) {
    check()
    let offset = 0
    let ordinal = segment.start
    let first = true
    const strictOrdinals = segment.end !== undefined || (strictLines && segment.paginated)
    const remainingBytes = maxBytes !== undefined ? Math.max(0, maxBytes - bytes) : undefined
    for await (const raw of segment.buffered ??
      lines(segment.path, segment.end, signal, remainingBytes)) {
      check()
      offset += raw.byteLength
      bytes += raw.byteLength
      if (maxBytes !== undefined && bytes > maxBytes) {
        throw new Error(CODEX_ROLLOUT_MAX_BYTES_ERROR)
      }
      if (strictLines && !raw.terminated && raw.line.length > 0) {
        throw new Error(CODEX_LOCAL_HISTORY_UNTERMINATED_ERROR)
      }
      if (!raw.line.trim()) {
        continue
      }
      if (!segment.buffered && maxRecords !== undefined && ++records > maxRecords) {
        throw new Error(CODEX_LOCAL_HISTORY_MAX_RECORDS_ERROR)
      }
      if (first) {
        first = false
        if (digestHeader(raw.line) !== segment.headerDigest) {
          throw new Error('The conversation history source changed during import.')
        }
      }
      const record = parseJsonObject(raw.line)
      if (strictLines && record === null) {
        throw new Error(CODEX_LOCAL_HISTORY_MALFORMED_ERROR)
      }
      if (
        strictOrdinals &&
        (record?.ordinal !== ordinal ||
          (segment.end && (!raw.terminated || ordinal >= segment.end.end_ordinal_exclusive)))
      ) {
        throw new Error('The conversation history ordinal or byte boundary is invalid.')
      }
      const payload = asRecord(record?.payload)
      const item = asRecord(payload?.item)
      const id = extractString(item?.id) ?? extractString(payload?.id) ?? extractString(record?.id)
      const recordId = `${segment.rolloutId}:${id ?? `#${ordinal}`}`
      input.visitRecord?.({
        record,
        segmentId: segment.rolloutId,
        paginated: segment.paginated,
        ordinal,
        offset: offset - raw.byteLength,
        selected: segment.end === undefined,
        recordId
      })
      ordinal += 1
      if (isCodexVisibleHistoryRecord(record, segment.paginated)) {
        input.visit(
          raw.line,
          transcriptFallbackId(segment.path, offset - raw.byteLength),
          segment.end === undefined,
          segment.paginated ? recordId : undefined
        )
      }
    }
    if (
      (first && segment.headerDigest !== null) ||
      (segment.end &&
        (offset !== segment.end.end_byte_offset || ordinal !== segment.end.end_ordinal_exclusive))
    ) {
      throw new Error('The conversation history prefix is truncated or mismatched.')
    }
  }
  return bytes
}

// Codex serializes timestamp, ordinal and type before the payload.
const COMPACTED_RECORD_HEAD =
  /^\{"timestamp":"[^"\\]*",(?:"ordinal":\d+,)?"type":"compacted","payload":\{/

/** Codex does not bound compaction checkpoints and Orca shows none of their content. */
function lines(path: string, end?: HistoryPosition, signal?: AbortSignal, maxBytes?: number) {
  return splitTranscriptStreamLines(
    readCodexRolloutBytes(path, end?.end_byte_offset, {
      signal,
      maxBytes
    }),
    maxBytes === undefined ? 16 * 1024 * 1024 : Math.min(16 * 1024 * 1024, maxBytes),
    (head) => COMPACTED_RECORD_HEAD.exec(head)?.[0].concat('}}')
  )
}

function digestHeader(line: string): string {
  return createHash('sha256').update(line).digest('hex')
}

function historyPosition(value: unknown): HistoryPosition {
  const record = asRecord(value)
  const thread_id = extractString(record?.thread_id)
  const end_ordinal_exclusive = record?.end_ordinal_exclusive
  const end_byte_offset = record?.end_byte_offset
  if (
    !thread_id ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(thread_id) ||
    typeof end_ordinal_exclusive !== 'number' ||
    !Number.isSafeInteger(end_ordinal_exclusive) ||
    end_ordinal_exclusive < 1 ||
    typeof end_byte_offset !== 'number' ||
    !Number.isSafeInteger(end_byte_offset) ||
    end_byte_offset < 1
  ) {
    throw new Error('The conversation history position is invalid.')
  }
  return { thread_id, end_ordinal_exclusive, end_byte_offset }
}
