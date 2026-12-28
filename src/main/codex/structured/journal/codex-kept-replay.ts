import type { CodexHelperToolDrop, CodexHelperToolWrite, KeptToolWrite } from './codex-kept-tool'
import { isCommand, matchesOldCall, type KeptCallComparison } from './codex-kept-tool-comparison'
import * as cut from '../../../native-chat/agent-session-journal/output/journal-tool-output-cap'
import { readRecord } from '../../app-server/codex-item-field-readers'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalToolCallItem,
  AgentJournalRowAttribution
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalTimelineView } from '../../../native-chat/agent-session-journal/writing/journal-timeline-view'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { estimateStructuredAgentSessionItemBytes } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'
import { CODEX_JOURNAL_ADMITTED } from './codex-structured-journal-contracts'

export const snapshotTools = ['commandExecution', 'mcpToolCall', 'dynamicToolCall']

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
  return missingPatch ||
    (saved.revision === (item.revision ?? 1) && extendsKeptReply(body, item.body))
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

export function snapshotBody(
  item: CodexHelperToolWrite,
  incoming: AgentJournalToolCallItem
): AgentJournalToolCallItem {
  return isCommand(incoming) || item.guarded === 'recover'
    ? { ...incoming, codexHelperSnapshot: true }
    : incoming
}

export function guardSnapshot(
  write: KeptToolWrite,
  { owner, sameTool, sameResult, compatible }: KeptCallComparison
): CodexHelperToolDrop | AgentJournalToolCallItem | undefined {
  const { item, incoming, saved, itemId, view } = write
  const { codexHelperTurnId: turnId, output: after } = incoming
  const recover = item.guarded !== 'capture' && (!owner || owner === turnId)
  const matching = matchesOldCall(saved, incoming)
  const equivalent = sameTool || (matching && isCommand(saved) && saved.state !== 'running')
  if (recover && owner && equivalent && compatible) {
    return undefined
  }
  if (recover && saved.state === 'running' && matching) {
    const body =
      saved.output && cut.lessOutput(saved.output, after) ? view.item(itemId)?.body : null
    const output = body?.kind === 'tool-call' ? body.output : undefined
    if (!output || (after && !cut.matchesSavedPrefix(output, after.head))) {
      return snapshotBody(item, incoming)
    }
    return {
      ...incoming,
      output,
      codexHelperSnapshot: true,
      codexHelperPreview: true
    }
  }
  if (!sameTool || !((sameResult && saved.output) || (owner === turnId && !after))) {
    return { kind: 'dropped' }
  }
  return { kind: 'dropped', reason: 'item-settled', retainedOutput: retained(write, !after) }
}

export function retained({ item, saved, row, view }: KeptToolWrite, keep: boolean) {
  const { output, mcpApp: app } = saved
  return {
    revision: row.revision,
    bytes:
      keep && output
        ? Buffer.byteLength(JSON.stringify({ output })) + (view.storedTextJsonBytes?.(row) ?? 0)
        : 0,
    app,
    refresh: item.appData && !app?.hasAppData
  }
}
