import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import {
  CODEX_SUBAGENT_ITEM_TYPE,
  readCodexNotificationThreadItem
} from '../background-work/codex-subagent-activity'
import { readCodexThreadItem } from '../items/codex-thread-item-identity'
import type {
  CodexSession,
  CodexStructuredSessionEvent
} from '../session-lifecycle/codex-structured-session-state'

const ANSWER_ITEM_TYPES: ReadonlySet<string> = new Set(['agentMessage', 'plan'])
// Not steps of the model's own: a person's steer (a new answer follows it) and helper reports.
const PASSING_ITEM_TYPES: ReadonlySet<string> = new Set(['userMessage', CODEX_SUBAGENT_ITEM_TYPE])

/** Codex drops the answer it is writing when a steer arrives, so other agents' mail waits until
 *  the turn moves on to its next item or ends. A finished answer still counts: mail that joined
 *  there would push it out of its place as the turn's last words. Finished commentary does not:
 *  Codex may next poll a running command, which starts no item. */
export function noteCodexAnswerWriting(
  session: Pick<CodexSession, 'threadId' | 'writingAnswer'> & {
    events?: Pick<StructuredAgentSessionEventSink, 'publish'>
  },
  event: Extract<CodexStructuredSessionEvent, { type: 'notification' }>
): void {
  if (event.threadId !== session.threadId) {
    return
  }
  if (event.method === 'turn/started') {
    // Not at the turn's end: the queue ignores this once the journal has recorded that end.
    session.writingAnswer = false
    return
  }
  const started = event.method === 'item/started'
  const item =
    started || event.method === 'item/completed'
      ? readCodexNotificationThreadItem(event.params, readCodexThreadItem)
      : null
  // An async delivery can arrive while a tool runs.
  if (!item || item.delivery === 'async' || PASSING_ITEM_TYPES.has(item.type)) {
    return
  }
  if (!started && !(item.type === 'agentMessage' && item.phase === 'commentary')) {
    return
  }
  const wrote = session.writingAnswer
  session.writingAnswer = started && ANSWER_ITEM_TYPES.has(item.type)
  if (wrote && !session.writingAnswer) {
    session.events?.publish({ queueOnly: true })
  }
}
