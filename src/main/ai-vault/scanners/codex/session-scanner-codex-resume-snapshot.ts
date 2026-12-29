import {
  isNullableString,
  readSessionAccumulatorSnapshot,
  sessionAccumulatorSnapshot
} from '../../parsing/session-accumulator-snapshot'
import type { CodexUsageSnapshot } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import type { CodexSessionParseState } from './session-scanner-codex-parser'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

// Bump when the Codex fold changes meaning, so older snapshots fall back to one full parse.
const CODEX_SNAPSHOT_VERSION = 3

const USAGE_FIELDS = [
  'inputTokens',
  'cachedInputTokens',
  'outputTokens',
  'reasoningOutputTokens',
  'totalTokens'
] as const

export function codexParseStateSnapshot(state: CodexSessionParseState): unknown {
  // Never checkpoint between a legacy image response and its possible user event.
  if (state.nonUserOrigin !== null || state.pendingImage) {
    return undefined
  }
  return {
    v: CODEX_SNAPSHOT_VERSION,
    accumulator: sessionAccumulatorSnapshot(state.accumulator),
    previousTotals: state.previousTotals,
    sawSessionMeta: state.sawSessionMeta,
    inInitialContext: state.inInitialContext,
    historyMode: state.historyMode,
    titleSource: state.titleSource
  }
}

/** Snapshots come from disk: anything off-shape is a miss that costs one full parse. */
export function readCodexParseStateSnapshot(
  value: unknown,
  filePath: string,
  messages: TranscriptMessageSink
): CodexSessionParseState | null {
  if (!isPlainRecord(value) || value.v !== CODEX_SNAPSHOT_VERSION) {
    return null
  }
  const accumulator = readSessionAccumulatorSnapshot(value.accumulator, 'codex', filePath, messages)
  const { previousTotals, sawSessionMeta, historyMode, titleSource, inInitialContext } = value
  if (
    !accumulator ||
    !isUsage(previousTotals) ||
    typeof sawSessionMeta !== 'boolean' ||
    typeof inInitialContext !== 'boolean' ||
    !isNullableString(historyMode) ||
    (titleSource !== null && titleSource !== 'meta' && titleSource !== 'user')
  ) {
    return null
  }
  return {
    accumulator,
    previousTotals,
    nonUserOrigin: null,
    sawSessionMeta,
    inInitialContext,
    historyMode,
    titleSource
  }
}

function isUsage(value: unknown): value is CodexUsageSnapshot | null {
  return (
    value === null ||
    (isPlainRecord(value) && USAGE_FIELDS.every((field) => Number.isFinite(value[field])))
  )
}
