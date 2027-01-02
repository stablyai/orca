import { open } from 'node:fs/promises'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { extractString } from '#shared/text/trimmed-string'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { readCodexRolloutBytes } from '../../../native-chat/transcript-history/codex/codex-rollout-history-stream'
import { splitTranscriptStreamLines } from '../../../native-chat/transcript-streaming/transcript-stream-lines'

const SESSION_META_MAX_BYTES = 16 * 1024 * 1024
const HEAD_BYTES = 64 * 1024

export type RolloutHistoryMode = 'legacy' | 'paginated' | null

type RolloutHeader =
  | ({ kind: 'settled' } & SettledMeta)
  | { kind: 'unfinished' }
  | { kind: 'error' }

const REQUIRED_META_FIELDS = ['session_id', 'id', 'timestamp', 'cwd', 'originator', 'cli_version']

type SettledMeta = {
  baseEndByteOffset?: number
  base: string | null
  attachedTo: string | null
  historyMode: RolloutHistoryMode
  cwd?: string | null
}

function parseHistoryMode(value: unknown): RolloutHistoryMode {
  return value === 'legacy' || value === 'paginated' ? value : null
}

function settleLine(line: string): SettledMeta | undefined {
  const record = parseJsonObject(line)
  const payload = asRecord(record?.payload)
  if (!payload) {
    return undefined
  }
  if (record?.type === 'session_meta') {
    const history = asRecord(payload.history_base)
    const base = extractString(history?.thread_id)?.toLowerCase() ?? null
    const attachedTo =
      payload.attached_thread === true
        ? (extractString(payload.forked_from_id)?.toLowerCase() ?? null)
        : null
    const historyMode = parseHistoryMode(payload.history_mode)
    const cwd = typeof payload.cwd === 'string' ? payload.cwd : null
    if (base || attachedTo) {
      const end = historyMode === 'paginated' ? history?.end_byte_offset : undefined
      const meta: SettledMeta = { base, attachedTo, historyMode, cwd }
      if (typeof end === 'number' && Number.isSafeInteger(end) && end > 0) {
        meta.baseEndByteOffset = end
      }
      return meta
    }
    const complete = REQUIRED_META_FIELDS.every((field) => typeof payload[field] === 'string')
    return complete ? { base: null, attachedTo: null, historyMode, cwd } : undefined
  }
  return record?.type === 'response_item' && typeof payload.type === 'string'
    ? { base: null, attachedTo: null, historyMode: null }
    : undefined
}

async function streamRolloutHeader(path: string): Promise<RolloutHeader> {
  let completeLines = false
  let trailingComplete = true
  let fallbackMode: RolloutHistoryMode = null
  let fallbackCwd: string | null = null
  for await (const { line, terminated } of splitTranscriptStreamLines(
    readCodexRolloutBytes(path),
    SESSION_META_MAX_BYTES
  )) {
    const trimmed = line.trim()
    if (trimmed) {
      const settled = settleLine(trimmed)
      if (settled) {
        return { kind: 'settled', ...settled, cwd: settled.cwd ?? fallbackCwd }
      }
      if (fallbackMode === null || fallbackCwd === null) {
        const record = parseJsonObject(trimmed)
        if (record?.type === 'session_meta') {
          const payload = asRecord(record.payload)
          fallbackMode ??= parseHistoryMode(payload?.history_mode)
          fallbackCwd ??= typeof payload?.cwd === 'string' ? payload.cwd : null
        }
      }
    }
    completeLines ||= terminated
    trailingComplete = terminated || !trimmed
  }
  return completeLines && trailingComplete
    ? {
        kind: 'settled',
        base: null,
        attachedTo: null,
        historyMode: fallbackMode,
        cwd: fallbackCwd
      }
    : { kind: 'unfinished' }
}

async function readOnce(path: string): Promise<RolloutHeader> {
  if (!path.endsWith('.zst')) {
    const handle = await open(path, 'r')
    const head = Buffer.allocUnsafe(HEAD_BYTES)
    const { bytesRead } = await handle.read(head, 0, HEAD_BYTES, 0).finally(() => handle.close())
    const text = head.subarray(0, bytesRead).toString('utf8')
    const lines = text.split('\n')
    const readWholeFile = bytesRead < HEAD_BYTES
    const checkCount = readWholeFile ? lines.length : lines.length - 1
    let completeLines = false
    let trailingComplete = true
    let fallbackMode: RolloutHistoryMode = null
    let fallbackCwd: string | null = null
    for (let i = 0; i < checkCount; i++) {
      const terminated = i < lines.length - 1
      const trimmed = lines[i].trim()
      if (trimmed) {
        const settled = settleLine(trimmed)
        if (settled) {
          return { kind: 'settled', ...settled, cwd: settled.cwd ?? fallbackCwd }
        }
        if (fallbackMode === null || fallbackCwd === null) {
          const record = parseJsonObject(trimmed)
          if (record?.type === 'session_meta') {
            const payload = asRecord(record.payload)
            if (readWholeFile) {
              fallbackMode ??= parseHistoryMode(payload?.history_mode)
            }
            fallbackCwd ??= typeof payload?.cwd === 'string' ? payload.cwd : null
          }
        }
      }
      completeLines ||= terminated
      trailingComplete = terminated || !trimmed
    }
    if (readWholeFile) {
      return completeLines && trailingComplete
        ? {
            kind: 'settled',
            base: null,
            attachedTo: null,
            historyMode: fallbackMode,
            cwd: fallbackCwd
          }
        : { kind: 'unfinished' }
    }
  }
  return streamRolloutHeader(path)
}

function siblingRepresentationPath(path: string): string {
  return path.endsWith('.zst') ? path.slice(0, -'.zst'.length) : `${path}.zst`
}

/**
 * Reads `history_base`, `attached_thread` parent, and `history_mode` from a rollout header.
 * Falls back immediately to the `.jsonl`/`.jsonl.zst` sibling on `ENOENT` (zero sleep).
 * Empty, partial, or vanished files return `{ kind: 'unfinished' }`; OS/decode read errors
 * (`EIO`, `EACCES`, corrupt zstd) return `{ kind: 'error' }` so callers mark scans incomplete.
 */
export async function readRolloutHeader(
  path: string,
  signal?: AbortSignal
): Promise<RolloutHeader> {
  signal?.throwIfAborted()
  const sibling = siblingRepresentationPath(path)
  for (const candidate of [path, sibling]) {
    try {
      return await readOnce(candidate)
    } catch (error) {
      if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
        throw error
      }
      if (!isDefinitiveAbsence(error)) {
        return { kind: 'error' }
      }
    }
  }
  return { kind: 'unfinished' }
}
