import { extractString } from '../../../../shared/text/trimmed-string'
import { MAX_EPOCH_MS } from '../../../../shared/time/epoch-ms'
import { asRecord } from '../../parsing/session-record-fields'
import { timestampMs } from '../../parsing/session-record-time'
import { updateTimelineMs } from '../../parsing/session-scanner-accumulator'
import type { SessionAccumulator } from '../../session-scanner-types'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'

/** The fields Orca reads from a vibe session's meta.json, extracted once so the parser and the
 *  sidecar enricher always agree on them. */
export type VibeMetaFields = {
  sessionId: string | null
  title: string | null
  cwd: string | null
  branch: string | null
  model: string | null
  totalTokens: number | null
  startMs: number
  endMs: number
}

// Anything finite but beyond Date's limit would throw in toISOString.
const validMs = (ms: number): number =>
  Number.isFinite(ms) && Math.abs(ms) <= MAX_EPOCH_MS ? ms : Number.NaN

export function vibeMetaFields(meta: Record<string, unknown>): VibeMetaFields {
  const stats = asRecord(meta.stats)
  const tokens = stats?.session_total_llm_tokens
  return {
    sessionId: extractString(meta.session_id),
    title: normalizeTitleText(extractString(meta.title) ?? '') || null,
    cwd: extractString(asRecord(meta.environment)?.working_directory),
    branch: extractString(meta.git_branch),
    model: extractString(asRecord(meta.config)?.active_model),
    totalTokens: typeof tokens === 'number' && Number.isFinite(tokens) ? tokens : null,
    startMs: validMs(timestampMs(meta.start_time)),
    endMs: validMs(timestampMs(meta.end_time))
  }
}

export function applyVibeMetaFields(accumulator: SessionAccumulator, fields: VibeMetaFields): void {
  accumulator.title = fields.title
  accumulator.cwd = fields.cwd
  accumulator.branch = fields.branch
  accumulator.model = fields.model
  accumulator.totalTokens = fields.totalTokens ?? 0
  // fields' timestamps are already milliseconds; updateTimeline would re-normalize them.
  if (Number.isFinite(fields.startMs)) {
    updateTimelineMs(accumulator, fields.startMs)
  }
  if (Number.isFinite(fields.endMs)) {
    updateTimelineMs(accumulator, fields.endMs)
  }
}
