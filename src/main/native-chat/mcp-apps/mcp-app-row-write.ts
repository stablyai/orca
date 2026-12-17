import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  StructuredAgentSessionEventSink,
  StructuredAgentSessionItemAppendOptions
} from '../agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { estimateStructuredAgentSessionItemBytes } from '../agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'

/** A snapshot finishes after its tool row was written, so it lands only on that row, never on one
 *  a rewind removed meanwhile. A completed preview already carries a terminal fallback. */
export function writeMcpAppRow(
  sink: StructuredAgentSessionEventSink,
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  options: StructuredAgentSessionItemAppendOptions,
  previous?: string
): void {
  if (sink.tryReviseResolvedItemAndPublish) {
    const bytes = estimateStructuredAgentSessionItemBytes(identity, body)
    sink.tryReviseResolvedItemAndPublish(
      bytes,
      { kind: 'literal-if-present', identity, body, expectedAppRevision: previous },
      options
    )
    return
  }
  sink.appendItem(identity, body, options)
  sink.publish()
}
