import { extractString } from '../../../../shared/text/trimmed-string'
import { buildClaudeUsageDedupeKey } from '../../../claude-usage/claude-usage-dedupe-key'
import { asRecord } from '../../parsing/session-record-fields'
import { numberValue } from '../../parsing/session-scanner-token-values'

export type ClaudeUsageTokens = readonly [
  input: number,
  output: number,
  cacheRead: number,
  cacheWrite: number
]

// A response's content-block lines are written together, so only recent responses can repeat.
const CLAUDE_RECENT_RESPONSES = 32

/** Tokens a Claude assistant line adds; lines of one response repeat its usage, keyed as Stats & Usage does. */
export function claudeResponseUsageDelta(
  counted: Map<string, ClaudeUsageTokens>,
  record: Record<string, unknown>,
  message: Record<string, unknown> | null
): number {
  const usage = asRecord(message?.usage)
  if (!usage) {
    return 0
  }
  const tokens: ClaudeUsageTokens = [
    numberValue(usage.input_tokens),
    numberValue(usage.output_tokens),
    numberValue(usage.cache_read_input_tokens),
    numberValue(usage.cache_creation_input_tokens)
  ]
  // Each line has its own uuid, so only message and request ids can repeat within a transcript.
  const key = buildClaudeUsageDedupeKey({
    requestId: extractString(record.requestId),
    message: { id: extractString(message?.id) }
  })
  if (!key) {
    return claudeUsageSum(tokens)
  }
  const previous = counted.get(key)
  if (!previous) {
    counted.set(key, tokens)
    if (counted.size > CLAUDE_RECENT_RESPONSES) {
      // Maps iterate in insertion order, so the first key is the oldest response.
      for (const oldest of counted.keys()) {
        counted.delete(oldest)
        break
      }
    }
    return claudeUsageSum(tokens)
  }
  // Streamed blocks can carry partial usage; keep each field's largest value like Stats & Usage.
  const largest: ClaudeUsageTokens = [
    Math.max(previous[0], tokens[0]),
    Math.max(previous[1], tokens[1]),
    Math.max(previous[2], tokens[2]),
    Math.max(previous[3], tokens[3])
  ]
  counted.set(key, largest)
  return claudeUsageSum(largest) - claudeUsageSum(previous)
}

function claudeUsageSum(tokens: ClaudeUsageTokens): number {
  return tokens[0] + tokens[1] + tokens[2] + tokens[3]
}
