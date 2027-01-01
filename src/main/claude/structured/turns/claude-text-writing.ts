import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { ClaudeSession } from '../claude-structured-session-state'
import { claudeRecord } from '../journal/claude-structured-item-translation'
import { claudeSessionStateEndsTurn } from './claude-session-state-turn-over'
import { isRootClaudeFrame } from './claude-turn-opening'

/** Whether Claude is on a piece of text after this root frame; undefined when it does not say. A
 *  piece that ended still counts until Claude begins something else: as the turn's last words it is
 *  its own reply, and a tool call's block opens well before the tool can run. */
function writesText(frame: Record<string, unknown>): boolean | undefined {
  if (frame.type !== 'stream_event') {
    return frame.type === 'result' ||
      frame.subtype === 'api_retry' ||
      claudeSessionStateEndsTurn(frame)
      ? false
      : undefined
  }
  const event = claudeRecord(frame.event)
  switch (event?.type) {
    case 'content_block_start':
      return claudeRecord(event.content_block)?.type === 'text'
    // A kept agent's replay can begin inside a block.
    case 'content_block_delta':
      return claudeRecord(event.delta)?.type === 'text_delta' || undefined
    case 'message_start':
      return false
    default:
      return undefined
  }
}

/** A message sent now would end that text, so a chat app's waits in the queue. */
export function noteClaudeTextWriting(
  session: Pick<ClaudeSession, 'writingText'> & {
    events?: Pick<StructuredAgentSessionEventSink, 'publish'>
  },
  frame: Record<string, unknown>,
  startsTurn = false
): void {
  const writing = startsTurn ? false : isRootClaudeFrame(frame) ? writesText(frame) : undefined
  if (writing === undefined) {
    return
  }
  const wrote = session.writingText
  session.writingText = writing
  if (wrote && !writing) {
    session.events?.publish({ queueOnly: true })
  }
}
