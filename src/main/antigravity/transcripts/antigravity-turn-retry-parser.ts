// Pure parsing and classification for Antigravity per-conversation `transcript.jsonl` retry steps
// and matching `machine_generate.go` backoff entries in `acp-server-*.log`.

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  mapProviderRetryTurnActivity,
  type ProviderRetryActivityInput
} from '../../native-chat/agent-session-wire/providers/provider-retry-activity'

const LOG_MATCH_WINDOW_MS = 10_000
const TRANSCRIPT_API_RETRY = /^API error \(attempt ([1-9]\d{0,5})\):\s*(.+)$/s
const SERVER_LOG_RETRY =
  /^[IWE](\d{2})(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{3})\d{3}\s+\d+ machine_generate\.go:\d+\] Run: attempt ([1-9]\d{0,5}) failed \((.+)\), retrying in (?:(\d+)m)?(\d+(?:\.\d+)?)(ms|s)$/
const RETRYABLE_HTTP_STATUS =
  /(?:\bHTTP\s+|\bcode\s+|\bstatus\s+|\bError\s+|\()(429|500|502|503|504|529)\b/i

const transcriptStepSchema = lazyZodSchema(() =>
  z.object({
    step_index: z.number().int().optional(),
    source: z.string().optional(),
    type: z.string().optional(),
    status: z.string().optional(),
    error: z.string().optional(),
    created_at: z.string().optional()
  })
)

type RetryClassification = Pick<
  ProviderRetryActivityInput,
  'status' | 'connectionError' | 'reason' | 'rawMessage'
>

export type ParsedAntigravityTranscriptRetry = {
  attempt: number
  rawDetail: string
  createdAtMs: number
  classification: RetryClassification
}

const NETWORK_CAUSES: readonly [RegExp, NonNullable<RetryClassification['reason']>, string][] = [
  [/stream idle timeout/i, 'stream_idle_timeout', 'Stream idle timeout'],
  [/deadline exceeded|timed? out|timeout/i, 'request_timed_out', 'Request timed out'],
  [/connection refused/i, 'connection_refused', 'Connection refused'],
  [
    /unexpected EOF|\bEOF\b|broken pipe|connection reset|connection closed/i,
    'connection_closed',
    'Connection closed'
  ],
  [/no such host|network is unreachable|\btls:|handshake/i, 'network_error', 'Network error']
]

// Only fixed codes/HTTP statuses leave the host; Go errors can include URLs, IPs and query params.
function classifyAntigravityRetryDetail(detail: string): RetryClassification | null {
  const httpMatch = RETRYABLE_HTTP_STATUS.exec(detail)
  if (httpMatch) {
    return { status: Number(httpMatch[1]) }
  }
  if (/\bRESOURCE_EXHAUSTED\b|rate.?limit|too many requests/i.test(detail)) {
    return { status: 429 }
  }
  if (/\bUNAVAILABLE\b|overloaded|no capacity|service is currently unavailable/i.test(detail)) {
    return { status: 503 }
  }
  for (const [pattern, reason, rawMessage] of NETWORK_CAUSES) {
    if (pattern.test(detail)) {
      return { connectionError: true, reason, rawMessage }
    }
  }
  return null
}

/** Parses newly appended lines from one conversation's `transcript.jsonl` for retry notices. */
export function parseAntigravityTranscriptRetryBatch(
  lines: readonly string[],
  options: {
    minCreatedAtMs?: number
    lastStepIndex?: number
    fallbackNow?: number
    /** When false, skip MODEL/DONE supersession parsing unless a retry appeared earlier in this batch. */
    trackClear?: boolean
  } = {}
): { retry: ParsedAntigravityTranscriptRetry | null; cleared: boolean; lastStepIndex: number } {
  const fallbackNow = options.fallbackNow ?? Date.now()
  // agy truncates `created_at` to whole seconds, so accept retries within the opening second.
  const minFloorMs =
    options.minCreatedAtMs === undefined
      ? undefined
      : Math.floor(options.minCreatedAtMs / 1000) * 1000
  let lastStepIndex = options.lastStepIndex ?? -1
  let retry: ParsedAntigravityTranscriptRetry | null = null
  let cleared = false

  for (const line of lines) {
    const maybeRetry = line.includes('API error (attempt ')
    const maybeClear =
      (retry !== null || options.trackClear !== false) &&
      line.includes('MODEL') &&
      line.includes('DONE')
    if (!maybeRetry && !maybeClear) {
      continue
    }
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch {
      continue
    }
    const parsedStep = transcriptStepSchema.safeParse(raw)
    if (!parsedStep.success) {
      continue
    }
    const record = parsedStep.data
    if (record.step_index !== undefined) {
      if (record.step_index <= lastStepIndex) {
        continue
      }
      lastStepIndex = record.step_index
    }
    if (record.source === 'SYSTEM' && record.type === 'ERROR_MESSAGE' && record.error) {
      const match = TRANSCRIPT_API_RETRY.exec(record.error)
      const rawDetail = match?.[2]?.trim()
      const classification = rawDetail ? classifyAntigravityRetryDetail(rawDetail) : null
      if (!match || !rawDetail || !classification) {
        continue
      }
      const parsedTime = record.created_at ? Date.parse(record.created_at) : Number.NaN
      const createdAtMs = Number.isFinite(parsedTime) ? parsedTime : fallbackNow
      if (minFloorMs !== undefined && createdAtMs < minFloorMs) {
        continue
      }
      retry = { attempt: Number(match[1]), rawDetail, createdAtMs, classification }
      cleared = false
    } else if (record.source === 'MODEL' && record.status === 'DONE') {
      retry = null
      cleared = true
    }
  }

  return { retry, cleared, lastStepIndex }
}

/** Looks up the matching `retrying in <delay>` record in `acp-server-*.log` for a transcript retry. */
export function antigravityRetryDelayFromServerLog(
  text: string,
  target: Pick<ParsedAntigravityTranscriptRetry, 'attempt' | 'rawDetail' | 'createdAtMs'>
): { observedAt: number; delayMs: number } | undefined {
  const lines = text.split(/\r?\n/)
  const anchor = new Date(target.createdAtMs)
  for (let index = lines.length - 2; index >= 0; index -= 1) {
    const match = SERVER_LOG_RETRY.exec(lines[index]!)
    if (!match) {
      continue
    }
    const [, month, day, hour, minute, second, millis, attempt, detail, minutes, seconds, unit] =
      match
    if (Number(attempt) !== target.attempt || detail!.trim() !== target.rawDetail) {
      continue
    }
    const date = new Date(target.createdAtMs)
    const logMonth = Number(month) - 1
    date.setFullYear(
      date.getFullYear() + Math.round((anchor.getMonth() - logMonth) / 12),
      logMonth,
      Number(day)
    )
    date.setHours(Number(hour), Number(minute), Number(second), Number(millis))
    const observedAt = date.getTime()
    const delayMs = Number(minutes ?? 0) * 60_000 + Number(seconds) * (unit === 'ms' ? 1 : 1000)
    if (
      Math.abs(observedAt - target.createdAtMs) <= LOG_MATCH_WINDOW_MS &&
      Number.isFinite(delayMs) &&
      delayMs > 0
    ) {
      return { observedAt, delayMs }
    }
  }
  return undefined
}

/** Builds the wire turn-activity payload for a parsed transcript retry and optional server log tail. */
export function toAntigravityRetryTurnActivity(
  retry: ParsedAntigravityTranscriptRetry,
  logText: string | null
) {
  const timing = logText ? antigravityRetryDelayFromServerLog(logText, retry) : undefined
  return mapProviderRetryTurnActivity({
    ...retry.classification,
    attempt: retry.attempt,
    observedAt: timing?.observedAt ?? retry.createdAtMs,
    delayMs: timing?.delayMs
  })
}
