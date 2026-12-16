import { journalMcpApp } from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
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
    const revise = sink.tryReviseResolvedItemAndPublish
    const resolution = { kind: 'literal-if-present' as const, identity, body }
    const admission = revise(bytes, resolution, options)
    const revision =
      previous ?? (body.kind === 'tool-call' ? journalMcpApp(body)?.revision : undefined)
    if (!admission.accepted && admission.reason === 'backpressure' && revision && sink.written) {
      // A retry can outlive the turn. Only replace the matching terminal fallback.
      void sink
        .written()
        .then((barrier) => {
          if (barrier.ok) {
            revise(bytes, { ...resolution, expectedAppRevision: revision }, options)
          }
        })
        .catch(() => {})
    }
    return
  }
  sink.appendItem(identity, body, options)
  sink.publish()
}
