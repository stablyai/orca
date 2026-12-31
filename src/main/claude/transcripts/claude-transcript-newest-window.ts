import { HISTORY_CATCH_UP_MAX_OPERATIONS } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import {
  claudeTranscriptItemKeys,
  claudeTranscriptPromptUuids,
  type ClaudeTranscriptItemReader
} from './claude-transcript-item-reader'
import { isClaudeTranscriptRootPrompt } from './claude-transcript-root-prompt'

/** Half the saved items one catch-up may depend on: importing the window again, with each prompt's
 *  turn, stays under that cap, so a window that landed but whose leaf wasn't saved still lands. */
const CLAUDE_TRANSCRIPT_WINDOW_MAX_KEYS = HISTORY_CATCH_UP_MAX_OPERATIONS / 2

/** The newest whole turns of a main chain (oldest first) that one catch-up can import. */
export function newestClaudeTranscriptWindow(
  rows: readonly Record<string, unknown>[],
  providerSessionId: string
): Record<string, unknown>[] {
  const keys = new Set<string>()
  let start = rows.length
  while (start > 0) {
    const held = keys.size
    for (const key of claudeTranscriptItemKeys(rows[start - 1], providerSessionId)) {
      keys.add(key)
    }
    // The newest row with items stays even alone past the cap, so none is skipped unseen.
    if (held > 0 && keys.size > CLAUDE_TRANSCRIPT_WINDOW_MAX_KEYS) {
      break
    }
    start -= 1
  }
  // A turn too large for the window alone is shown from where the window starts.
  const prompt = rows.findIndex((row, index) => index >= start && isClaudeTranscriptRootPrompt(row))
  return rows.slice(prompt === -1 ? start : prompt)
}

/** Imported rows land below every saved one, so a window starts at the newest turn the chat holds. */
export function claudeTranscriptWindowFromHeldTurn(
  rows: readonly Record<string, unknown>[],
  items: Pick<ClaudeTranscriptItemReader, 'saved' | 'localPrompt'>,
  providerSessionId: string
): readonly Record<string, unknown>[] {
  const held = rows.findLastIndex(
    (row) =>
      claudeTranscriptItemKeys(row, providerSessionId).some((key) => items.saved(key)) ||
      claudeTranscriptPromptUuids(row).some((uuid) => items.localPrompt(uuid))
  )
  const prompt = rows.findLastIndex(
    (row, index) => index <= held && isClaudeTranscriptRootPrompt(row)
  )
  return prompt === -1 ? rows : rows.slice(prompt)
}
