import { isLocalCommandOutputText } from '../../../shared/native-chat/tools/native-chat-command-output'
import { claudeRecord } from '../structured/journal/claude-structured-item-translation'
import { decodeClaudeTranscriptLine } from '../../native-chat/transcript-decoding/transcript-line-decoders-claude'
import { isLocalCommandCaveatRow } from './claude-rewind-fork'
import { isClaudeTranscriptFinalReply } from './claude-transcript-turn-end'
import type { ClaudeTranscriptTail } from './claude-transcript-tail'
import { HISTORY_CATCH_UP_MAX_OPERATIONS } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { claudeTranscriptItemKeys } from './claude-transcript-item-reader'
import { isClaudeTranscriptRootPrompt } from './claude-transcript-root-prompt'

// Leave room for turn dependencies when a window is replayed before its leaf was saved.
const CLAUDE_TRANSCRIPT_WINDOW_MAX_KEYS = HISTORY_CATCH_UP_MAX_OPERATIONS / 2

// A partial external turn must stay retryable.
export function isCompleteClaudeTranscriptTail(tail: ClaudeTranscriptTail): boolean {
  let complete = true
  for (const row of tail.rows) {
    if (row.type === 'system') {
      if (row.subtype === 'turn_duration' || row.subtype === 'local_command') {
        complete = true
      }
    } else if (row.type === 'user') {
      const content = claudeRecord(row.message)?.content
      complete =
        isLocalCommandCaveatRow(row) ||
        (typeof content === 'string' && isLocalCommandOutputText(content))
    } else if (
      row.type === 'attachment' &&
      decodeClaudeTranscriptLine(JSON.stringify(row), String(row.uuid))?.role === 'user'
    ) {
      complete = false
    } else if (row.type === 'assistant') {
      complete = isClaudeTranscriptFinalReply(row)
    }
  }
  return complete
}

/** Start at a whole turn so a reply never attaches to a prompt across the gap. */
export function* newestClaudeTranscriptWindows(
  tail: ClaudeTranscriptTail,
  providerSessionId: string,
  hasOwnItem?: (key: string) => boolean
): Generator<Record<string, unknown>[]> {
  const { rows } = tail
  if (
    !rows.every((row) => row.sessionId === undefined || row.sessionId === providerSessionId) ||
    !isCompleteClaudeTranscriptTail(tail)
  ) {
    return
  }
  const keys = new Set<string>()
  let start = rows.length
  while (start > 0) {
    for (const key of claudeTranscriptItemKeys(rows[start - 1], providerSessionId)) {
      keys.add(key)
    }
    if (keys.size > CLAUDE_TRANSCRIPT_WINDOW_MAX_KEYS) {
      break
    }
    start -= 1
  }
  // The first few batches can already be saved. Resume at the last saved prompt to include
  // its reply and avoid skipping the middle of the transcript.
  if (hasOwnItem && !tail.rewound) {
    const saved = rows.findLastIndex(
      (row) =>
        isClaudeTranscriptRootPrompt(row) &&
        claudeTranscriptItemKeys(row, providerSessionId).some(hasOwnItem)
    )
    if (saved > 0 && saved < start) {
      yield rows.slice(saved)
    }
  }
  const prompt = rows.findIndex((row, index) => index >= start && isClaudeTranscriptRootPrompt(row))
  if (prompt !== -1) {
    yield rows.slice(prompt)
  }
}
