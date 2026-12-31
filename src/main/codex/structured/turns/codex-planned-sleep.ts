import { readCodexNotificationThreadItem } from '../background-work/codex-subagent-activity'
import { readCodexThreadItem } from '../items/codex-thread-item-identity'
import { isCodexHistoricalReplay } from '../launch/codex-auth-retirement'
import type {
  CodexSession,
  CodexStructuredSessionEvent
} from '../session-lifecycle/codex-structured-session-state'

/** The longest sleep Codex accepts. */
const MAX_SLEEP_MS = 12 * 60 * 60_000

/** A sleep writes no journal row, so its planned end is kept here. Whatever the model starts next
 *  drops it, so an old plan never hides a hang. */
export function noteCodexPlannedSleep(
  session: Pick<CodexSession, 'threadId' | 'sleepingUntil' | 'connection'>,
  event: Extract<CodexStructuredSessionEvent, { type: 'notification' }>,
  now = event.observedAt ?? Date.now()
): void {
  if (event.threadId !== session.threadId) {
    return
  }
  if (event.method === 'turn/started' || event.method === 'turn/completed') {
    session.sleepingUntil = undefined
    return
  }
  const started = event.method === 'item/started'
  if (!started && event.method !== 'item/completed') {
    return
  }
  const item = readCodexNotificationThreadItem(event.params, readCodexThreadItem)
  const sleeps = item?.type === 'sleep'
  if (started) {
    const ms = sleeps ? Number(item.durationMs) : 0
    // A replayed start says nothing about when the sleep began.
    session.sleepingUntil =
      ms > 0 && ms <= MAX_SLEEP_MS && !isCodexHistoricalReplay(session) ? now + ms : undefined
  } else if (sleeps && session.sleepingUntil !== undefined) {
    session.sleepingUntil = Math.min(session.sleepingUntil, now)
  }
}
