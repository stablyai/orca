import type { StructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'

/** The one note a chat shows when its kept agent couldn't take a message and a new one did; every
 *  message that agent turned away shares it. */
export function noteKeptClaudeAgentReplaced(session: {
  events: StructuredAgentSessionEventSink | undefined
  acquisitionGeneration: string
}): void {
  noteClaudeAgentReplaced(session, 'kept-agent-replaced')
}

/** The one note a chat shows when a faulted agent couldn't take a message and a new one did. */
export function noteFaultedClaudeAgentReplaced(session: {
  events: StructuredAgentSessionEventSink | undefined
  acquisitionGeneration: string
}): void {
  noteClaudeAgentReplaced(session, 'faulted-agent-replaced')
}

function noteClaudeAgentReplaced(
  session: {
    events: StructuredAgentSessionEventSink | undefined
    acquisitionGeneration: string
  },
  prefix: 'kept-agent-replaced' | 'faulted-agent-replaced'
): void {
  session.events?.appendItem(
    { provider: 'orca', clientMessageId: `${prefix}:${session.acquisitionGeneration}` },
    {
      kind: 'status',
      tone: 'neutral',
      text: 'Orca restarted this chat\u2019s agent to send your message.'
    },
    { turnScope: { kind: 'thread' } }
  )
  session.events?.publish()
}
