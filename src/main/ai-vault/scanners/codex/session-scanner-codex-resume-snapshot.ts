import {
  isNullableString,
  readSessionAccumulatorSnapshot,
  sessionAccumulatorSnapshot
} from '../../parsing/session-accumulator-snapshot'
import type { CodexUsageSnapshot } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import type { CodexSessionParseState } from './session-scanner-codex-parser'
import { isPlainRecord } from '#shared/validation/plain-record'

// Bump when the Codex fold changes meaning, so older snapshots fall back to one full parse.
const CODEX_SNAPSHOT_VERSION = 2

const USAGE_FIELDS = [
  'inputTokens',
  'cachedInputTokens',
  'outputTokens',
  'reasoningOutputTokens',
  'totalTokens'
] as const

export function codexParseStateSnapshot(state: CodexSessionParseState): unknown {
  // Non-user transcripts stop after their first record; resuming them saves nothing.
  if (state.nonUserOrigin !== null) {
    return undefined
  }
  return {
    v: CODEX_SNAPSHOT_VERSION,
    accumulator: sessionAccumulatorSnapshot(state.accumulator),
    previousTotals: state.previousTotals,
    sawSessionMeta: state.sawSessionMeta,
    inInitialContext: state.inInitialContext,
    historyMode: state.historyMode,
    expectedLegacyCopy: state.expectedLegacyCopy,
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
  const {
    expectedLegacyCopy,
    previousTotals,
    sawSessionMeta,
    historyMode,
    titleSource,
    inInitialContext
  } = value
  if (
    !accumulator ||
    !isUsage(previousTotals) ||
    (expectedLegacyCopy !== undefined && typeof expectedLegacyCopy !== 'string') ||
    typeof sawSessionMeta !== 'boolean' ||
    (inInitialContext !== undefined && typeof inInitialContext !== 'boolean') ||
    !isNullableString(historyMode) ||
    (titleSource !== null && titleSource !== 'meta' && titleSource !== 'user')
  ) {
    return null
  }
  if (inInitialContext === undefined && sawSessionMeta && historyMode !== 'paginated') {
    // An old checkpoint can outlive its repaired row or end before the first turn.
    const marker = '<environment_context>'
    const hasRequest = titleSource === 'user' || accumulator.lastUserPrompt !== null
    if (
      !hasRequest ||
      accumulator.title?.startsWith(marker) ||
      accumulator.firstUserPrompt?.startsWith(marker) ||
      accumulator.previewMessages.some((m) => m.role === 'user' && m.text.startsWith(marker))
    ) {
      return null
    }
  }
  return {
    accumulator,
    previousTotals,
    expectedLegacyCopy,
    nonUserOrigin: null,
    sawSessionMeta,
    inInitialContext: inInitialContext ?? false,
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
