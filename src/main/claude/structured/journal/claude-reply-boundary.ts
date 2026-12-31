import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { agentSessionReplyBoundaryBody } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { isRootClaudeFrame } from '../turns/claude-turn-opening'
import type { ClaudeOpenTurn } from '../turns/claude-open-turn'
import { claudeRecord, claudeText } from './claude-structured-item-translation'

/**
 * A Stop hook that returns `additionalContext` makes Claude go on in the same turn, and no frame
 * says so. The stream still shows it: a root message stopped with `end_turn`, then the next root
 * message starts with no result and no user frame between. That finished reply gets a reply boundary.
 * Any root user frame between them cancels the boundary: a send-back or a steer already marks the
 * reply with its own row, but one that leaves no row (a task notification) leaves it unmarked.
 * Command turns hide their replies, so they get none, and neither does output outside a turn.
 */
export function createClaudeReplyBoundary(deps: {
  sink: StructuredAgentSessionEventSink
  turn: Pick<ClaudeOpenTurn, 'id' | 'command' | 'turnScope'>
}): (message: Record<string, unknown>) => void {
  let current: { id: string; spoke: boolean } | null = null
  let finished: { key: string; turnId: string } | null = null
  return (message) => {
    if (!isRootClaudeFrame(message)) {
      return
    }
    if (message.type === 'user' || message.type === 'result') {
      finished = null
      return
    }
    const event = message.type === 'stream_event' ? claudeRecord(message.event) : null
    const delta = claudeRecord(event?.delta)
    if (event?.type === 'message_start') {
      if (finished && finished.turnId === deps.turn.id) {
        deps.sink.appendItem(
          { provider: 'orca', clientMessageId: `claude-reply-boundary:${finished.key}` },
          { kind: 'status', ...agentSessionReplyBoundaryBody() },
          { turnScope: deps.turn.turnScope, lifecycle: true }
        )
        deps.sink.publish()
      }
      finished = null
      const id = claudeText(claudeRecord(event.message)?.id)
      current = id ? { id, spoke: false } : null
    } else if (current && delta?.type === 'text_delta') {
      current.spoke ||= /\S/.test(claudeText(delta.text) ?? '')
    } else if (
      current?.spoke &&
      delta?.stop_reason === 'end_turn' &&
      deps.turn.id !== null &&
      !deps.turn.command
    ) {
      // Some gateways give every message one id; the frame's uuid is unique and survives a replay.
      finished = { key: claudeText(message.uuid) ?? current.id, turnId: deps.turn.id }
    }
  }
}
