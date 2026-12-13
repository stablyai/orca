import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  StructuredAgentSessionEventSink,
  StructuredAgentSessionItemAppendOptions
} from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { estimateToolTimingRevisionBytes } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'

export function writeClaudeToolRow(
  sink: StructuredAgentSessionEventSink,
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  options: StructuredAgentSessionItemAppendOptions,
  replayed: boolean
): void {
  if (!replayed || !sink.tryReviseResolvedItem) {
    sink.appendItem(identity, body, options)
    return
  }
  sink.tryReviseResolvedItem(
    estimateToolTimingRevisionBytes(identity, body),
    { kind: 'literal', identity, body, keepsSavedToolTiming: true },
    options
  )
}
