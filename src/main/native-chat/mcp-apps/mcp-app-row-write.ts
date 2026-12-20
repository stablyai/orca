import { trackMcpAppPublication } from './mcp-app-previews'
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
    const app = body.kind === 'tool-call' ? body.mcpAppView : undefined
    const finish =
      previous && app?.viewId && !app.cancelled && !app.previewState
        ? trackMcpAppPublication(app.viewId, !!sink.written)
        : undefined
    const admission = sink.tryReviseResolvedItemAndPublish(
      bytes,
      { kind: 'literal-if-present', identity, body, expectedAppRevision: previous },
      options,
      finish
    )
    if (!admission.accepted) {
      finish?.()
    } else if (finish && sink.written) {
      // A closed sink can drop the write without delivering an outcome.
      void sink.written().then(finish, finish)
    }
    return
  }
  sink.appendItem(identity, body, options)
  sink.publish()
}
