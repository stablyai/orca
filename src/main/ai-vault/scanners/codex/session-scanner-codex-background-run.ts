import { asRecord } from '../../parsing/session-record-fields'
import { extractString } from '../../../../shared/text/trimmed-string'
import type { SessionAccumulator } from '../../session-scanner-types'
import { isCodexUserItem } from './session-scanner-codex-message-records'

type CodexRunState = {
  accumulator: SessionAccumulator
  sawSessionMeta: boolean
}

/**
 * A `codex exec` or scheduled thread is a background run until a user message arrives in a second
 * turn. Unlike a non-user thread it stays in history.
 */
export function trackCodexBackgroundRun(
  state: CodexRunState,
  recordType: unknown,
  payload: Record<string, unknown> | null
): void {
  if (!payload) {
    return
  }
  if (recordType === 'session_meta') {
    // Forks copy parent metadata later; only the first defines this thread.
    if (!state.sawSessionMeta) {
      const threadSource =
        extractString(payload.thread_source) ?? extractString(payload.threadSource)
      state.accumulator.backgroundRun =
        payload.source === 'exec' || threadSource?.toLowerCase() === 'automation'
    }
    return
  }
  const { accumulator } = state
  if (recordType === 'turn_context') {
    accumulator.codexTurnId = extractString(payload.turn_id) ?? accumulator.codexTurnId
    return
  }
  const isUserMessage =
    recordType === 'event_msg' &&
    (payload.type === 'user_message' ||
      (payload.type === 'item_completed' && isCodexUserItem(asRecord(payload.item))))
  const turnId = extractString(payload.turn_id) ?? accumulator.codexTurnId
  if (!isUserMessage || !turnId || !accumulator.backgroundRun) {
    return
  }
  accumulator.codexOpeningTurnId ??= turnId
  if (turnId !== accumulator.codexOpeningTurnId) {
    accumulator.backgroundRun = false
  }
}
