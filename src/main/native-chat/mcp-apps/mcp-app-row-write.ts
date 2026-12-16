import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  StructuredAgentSessionEventSink,
  StructuredAgentSessionItemAppendOptions
} from '../agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import {
  estimateStructuredAgentSessionItemBytes,
  estimateToolTimingRevisionBytes
} from '../agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'

/** A snapshot finishes after its tool row was written, so it lands only on that row, never on one
 *  a rewind removed meanwhile. A refused write leaves the plain row. */
export function writeMcpAppRow(
  sink: StructuredAgentSessionEventSink,
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  options: StructuredAgentSessionItemAppendOptions,
  preservation: { keepsSavedToolTiming?: true } = {}
): void {
  if (sink.tryReviseResolvedItemAndPublish) {
    sink.tryReviseResolvedItemAndPublish(
      preservation.keepsSavedToolTiming
        ? estimateToolTimingRevisionBytes(identity, body)
        : estimateStructuredAgentSessionItemBytes(identity, body),
      { kind: 'literal-if-present', identity, body, ...preservation },
      options
    )
    return
  }
  sink.appendItem(identity, body, options)
  sink.publish()
}
