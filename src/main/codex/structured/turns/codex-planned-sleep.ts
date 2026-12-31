import { readCodexNotificationThreadItem } from '../background-work/codex-subagent-activity'
import { readCodexThreadItem } from '../items/codex-thread-item-identity'
import type {
  CodexSession,
  CodexStructuredSessionEvent
} from '../session-lifecycle/codex-structured-session-state'

/** A sleep writes no journal row, so its planned end is kept here; one that ends early moves it up. */
export function noteCodexPlannedSleep(
  session: Pick<CodexSession, 'threadId' | 'sleepingUntil'>,
  event: Extract<CodexStructuredSessionEvent, { type: 'notification' }>,
  now = Date.now()
): void {
  if (event.threadId !== session.threadId) {
    return
  }
  if (event.method === 'turn/started') {
    // A stopped turn may leave its sleep unfinished.
    session.sleepingUntil = undefined
    return
  }
  const started = event.method === 'item/started'
  if (!started && event.method !== 'item/completed') {
    return
  }
  const item = readCodexNotificationThreadItem(event.params, readCodexThreadItem)
  if (item?.type !== 'sleep') {
    return
  }
  if (!started) {
    session.sleepingUntil = Math.min(session.sleepingUntil ?? now, now)
  } else if (typeof item.durationMs === 'number') {
    session.sleepingUntil = now + item.durationMs
  }
}
