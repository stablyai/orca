import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  StructuredAgentSessionEventSink,
  StructuredAgentSessionItemAppendOptions
} from '../agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { estimateStructuredAgentSessionItemBytes } from '../agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'

/** A snapshot finishes after its tool row was written, so it lands only on that row, never on one
 *  a rewind removed meanwhile. A refused write leaves the plain row. */
export function writeMcpAppRow(
  sink: StructuredAgentSessionEventSink,
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  options: StructuredAgentSessionItemAppendOptions
): void | (() => void) {
  if (sink.tryReviseResolvedItemAndPublish) {
    const bytes = estimateStructuredAgentSessionItemBytes(identity, body)
    sink.tryReviseResolvedItemAndPublish(
      bytes,
      { kind: 'literal-if-present', identity, body },
      options
    )
    const app = body.kind === 'tool-call' && body.mcpApp
    if (!app) {
      return
    }
    // A pending check needs only the reference, not the tool's arguments or result.
    return () => {
      sink.tryReviseResolvedItemAndPublish?.(
        bytes,
        { kind: 'missing-mcp-app', identity, app },
        options
      )
    }
  }
  sink.appendItem(identity, body, options)
  sink.publish()
}
