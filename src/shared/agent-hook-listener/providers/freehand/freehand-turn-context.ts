import {
  readFreehandSessionTurnSnapshot,
  type FreehandSessionTurnSnapshot
} from './freehand-session-files'

/** Bounded synchronous session snapshot read for Freehand hooks, kept one hop below provider-dispatch. */
export function readFreehandTurnContext(
  eventName: unknown,
  hookPayload: Record<string, unknown>
): FreehandSessionTurnSnapshot {
  if (eventName === 'on_session_start') {
    return { prompt: null }
  }
  return readFreehandSessionTurnSnapshot(hookPayload, {
    includeLastAssistantMessage: eventName === 'post_turn'
  })
}
