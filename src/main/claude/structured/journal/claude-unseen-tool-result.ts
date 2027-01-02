import { toolCallTimingReserveBytes } from '#shared/agent-session/journal/agent-journal-tool-call-lifecycle'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  StructuredAgentSessionEventSink,
  StructuredAgentSessionItemAppendOptions
} from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { estimateStructuredAgentSessionItemBytes } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'

/** A result whose tool use this translator never saw, as in a replay that starts after it, carries
 *  only a fallback name: it leaves a finished row, and the app it may hold, as it is. A running or
 *  absent row takes it as before. */
export function writeClaudeUnseenToolResult(
  sink: StructuredAgentSessionEventSink,
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  options: StructuredAgentSessionItemAppendOptions
): void {
  if (!sink.tryReviseResolvedItem) {
    sink.appendItem(identity, body, options)
    return
  }
  sink.tryReviseResolvedItem(
    estimateStructuredAgentSessionItemBytes(identity, body) + toolCallTimingReserveBytes(body),
    { kind: 'guarded-item', identity, body, change: 'close' },
    options
  )
}
