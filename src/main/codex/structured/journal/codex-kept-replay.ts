import { readRecord } from '../../app-server/codex-item-field-readers'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalRowAttribution
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalTimelineView } from '../../../native-chat/agent-session-journal/writing/journal-timeline-view'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { estimateStructuredAgentSessionItemBytes } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'
import { CODEX_JOURNAL_ADMITTED } from './codex-structured-journal-contracts'

export type KeptSnapshotItem = {
  kind: 'codex-kept-item'
  turnId: string | null
  identity: AgentJournalItemIdentity
  body: AgentJournalItemBody
  revision?: number
}

export function extendsKeptReply(previous: AgentJournalItemBody, body: AgentJournalItemBody) {
  if (previous.kind !== 'message' || body.kind !== 'message') {
    return false
  }
  const before = previous.blocks[0]
  const after = body.blocks[0]
  return (
    previous.role === 'assistant' &&
    body.role === 'assistant' &&
    previous.blocks.length === 1 &&
    before?.type === 'text' &&
    after?.type === 'text' &&
    after.text.startsWith(before.text)
  )
}

export function resolveKeptSnapshotItem(view: JournalTimelineView, item: KeptSnapshotItem) {
  const saved = view.item(agentJournalItemKey(item.identity))
  // Only a matched empty slot (revision zero) can admit a new reply from a snapshot.
  if (!saved) {
    return item.body.kind !== 'message' || item.revision === 0 ? item : null
  }
  const { body } = saved
  const changes = body.kind === 'tool-call' ? readRecord(body.input).changes : null
  const missingPatch =
    item.body.kind === 'diff' &&
    body.kind === 'tool-call' &&
    body.name === 'apply_patch' &&
    body.state === 'completed' &&
    !body.output &&
    item.turnId &&
    body.codexHelperTurnId === item.turnId &&
    (changes === null || (Array.isArray(changes) && !changes.length))
  return saved.revision === (item.revision ?? 1) &&
    (missingPatch || extendsKeptReply(body, item.body))
    ? item
    : null
}

export function writeKeptSnapshotItem(
  sink: StructuredAgentSessionEventSink,
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  turnId: string | null,
  options: AgentJournalRowAttribution,
  revision?: number
) {
  return (
    sink.tryReviseResolvedItemAndPublish?.(
      estimateStructuredAgentSessionItemBytes(identity, body),
      { kind: 'codex-kept-item', identity, body, turnId, revision },
      options
    ) ?? CODEX_JOURNAL_ADMITTED
  )
}
