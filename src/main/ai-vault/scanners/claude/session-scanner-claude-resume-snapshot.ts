import { isPlainRecord } from '#shared/validation/plain-record'
import {
  isNullableString,
  readSessionAccumulatorSnapshot,
  sessionAccumulatorSnapshot
} from '../../parsing/session-accumulator-snapshot'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import { readClaudeAccountCopyFacts } from './claude-account-copy-facts'
import { CLAUDE_RECENT_RESPONSES, type ClaudeUsageTokens } from './claude-response-usage'
import type { ClaudeSessionParseState } from './session-scanner-primary-parsers'

// Bump when the Claude fold changes meaning, so older snapshots fall back to one full parse.
const CLAUDE_SNAPSHOT_VERSION = 2

export function claudeParseStateSnapshot(state: ClaudeSessionParseState): unknown {
  return {
    v: CLAUDE_SNAPSHOT_VERSION,
    accumulator: sessionAccumulatorSnapshot(state.accumulator),
    metaTitle: state.metaTitle,
    generatedTitle: state.generatedTitle,
    firstUserTitle: state.firstUserTitle,
    afterLocalCommandCaveat: state.afterLocalCommandCaveat,
    pendingBucket: state.pendingBucket,
    responseUsage: [...state.responseUsage],
    copyFacts: state.copyFacts
  }
}

export function readClaudeParseStateSnapshot(
  value: unknown,
  filePath: string,
  messages: TranscriptMessageSink
): ClaudeSessionParseState | null {
  if (!isPlainRecord(value) || value.v !== CLAUDE_SNAPSHOT_VERSION) {
    return null
  }
  const accumulator = readSessionAccumulatorSnapshot(
    value.accumulator,
    'claude',
    filePath,
    messages
  )
  const responseUsage = readResponseUsage(value.responseUsage)
  const copyFacts = readClaudeAccountCopyFacts(value.copyFacts)
  const { metaTitle, generatedTitle, firstUserTitle, afterLocalCommandCaveat, pendingBucket } =
    value
  if (
    !accumulator ||
    !responseUsage ||
    !copyFacts ||
    !isNullableString(metaTitle) ||
    !isNullableString(generatedTitle) ||
    !isNullableString(firstUserTitle) ||
    typeof afterLocalCommandCaveat !== 'boolean' ||
    !isNullableString(pendingBucket)
  ) {
    return null
  }
  return {
    accumulator,
    metaTitle,
    generatedTitle,
    firstUserTitle,
    afterLocalCommandCaveat,
    pendingBucket,
    responseUsage,
    copyFacts
  }
}

function readResponseUsage(value: unknown): Map<string, ClaudeUsageTokens> | null {
  if (!Array.isArray(value) || value.length > CLAUDE_RECENT_RESPONSES) {
    return null
  }
  const usage = new Map<string, ClaudeUsageTokens>()
  for (const entry of value) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !isUsageTokens(entry[1])) {
      return null
    }
    usage.set(entry[0], entry[1])
  }
  return usage
}

function isUsageTokens(value: unknown): value is ClaudeUsageTokens {
  return Array.isArray(value) && value.length === 4 && value.every(Number.isFinite)
}
