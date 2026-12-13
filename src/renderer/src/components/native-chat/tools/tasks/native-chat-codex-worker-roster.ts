import {
  codexCollabRowAgentIds,
  isCodexCollabToolRowName
} from '../../../../../../shared/agent-hook-listener/providers/codex/codex-collab-agent-tools'
import type { StructuredAgentSubagentRoster } from '../../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { parseAgentJournalItemKey } from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { compareAgentJournalItems } from '../../../../../../shared/agent-session/journal/agent-session-journal-position'
import { readAgentJournalTurn } from '../../../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { NativeChatSubagentBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatProseToMarkdown } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-prose'
import { subagentItemBlock } from '../../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-items'

function turnOf(item: AgentJournalRenderItem | undefined): string | undefined {
  return item?.turnScope?.kind === 'turn' ? item.turnScope.turnItemId : undefined
}

/** The roster is revised at first spawn. Current run details belong only to its own parent turn. */
export function scopeCodexWorkerRoster(
  items: readonly AgentJournalRenderItem[],
  turn: AgentJournalRenderItem,
  scoped: readonly AgentJournalRenderItem[],
  retained?: StructuredAgentSubagentRoster
): { items: readonly AgentJournalRenderItem[]; missingRoster: boolean } {
  const turns = items.flatMap((item) => {
    const record = item.agentId === undefined && readAgentJournalTurn(item.body)
    return record ? [{ item, startedAt: record.startedAt ?? item.observedAt }] : []
  })
  const turnById = new Map(turns.map(({ item }) => [item.itemId, item]))
  const childRows = new Map<string, AgentJournalRenderItem[]>()
  const scopedChildren = new Map<string, AgentJournalRenderItem[]>()
  const rosterItems = new Set<string>()
  for (const item of items) {
    if (item.agentId !== undefined && item.producerKind !== 'background') {
      const rows = childRows.get(item.agentId) ?? []
      if (rows.length === 0) {
        childRows.set(item.agentId, rows)
      }
      rows.push(item)
      if (turnOf(item) === turn.itemId) {
        const scopedRows = scopedChildren.get(item.agentId) ?? []
        if (scopedRows.length === 0) {
          scopedChildren.set(item.agentId, scopedRows)
        }
        scopedRows.push(item)
      }
    }
  }
  // A resumed helper's first output can lag both its caller and its off-page roster revision.
  const missing = new Set(scopedChildren.keys())
  for (const { body, producerKind } of scoped) {
    if (
      producerKind !== 'background' &&
      body.kind === 'tool-call' &&
      body.state !== 'failed' &&
      isCodexCollabToolRowName(body.name)
    ) {
      for (const id of codexCollabRowAgentIds(body.input)) {
        missing.add(id)
      }
    }
  }
  const from = readAgentJournalTurn(turn.body)?.startedAt ?? turn.observedAt
  const until =
    turns.find(({ item }) => compareAgentJournalItems(item, turn) > 0)?.startedAt ?? Infinity
  for (const { entry } of retained?.values() ?? []) {
    if (entry.startedAt !== undefined && entry.startedAt >= from && entry.startedAt < until) {
      missing.add(entry.id)
    }
  }
  const roster: AgentJournalRenderItem[] = []
  for (const item of items) {
    if (item.body.kind !== 'message') {
      continue
    }
    const block = subagentItemBlock(item.body)
    if (!block) {
      continue
    }
    rosterItems.add(item.itemId)
    const originalId = turnOf(item)
    const original = turnById.get(originalId ?? '') ?? item
    const rowsHere = scopedChildren.get(block.id)
    const startedAt = block.startedAt
    // Later invocations carry a new start time even when no child row has landed yet.
    const timed =
      startedAt === undefined
        ? undefined
        : turns.findLast(
            ({ item: candidate, startedAt: from }) =>
              from <= startedAt && compareAgentJournalItems(candidate, original) > 0
          )?.item
    const children = childRows.get(block.id)
    // Assistant message keys carry Codex's child turn ID. Take the first row of that run, before
    // a background child can deliver more rows while a different root turn is active.
    const exact = block.run
      ? children?.find((row) => {
          const key = parseAgentJournalItemKey(row.itemId)
          return key?.provider === 'codex' && key.turnId === block.run && turnOf(row) !== undefined
        })
      : undefined
    const latestId = turnOf(exact) ?? timed?.itemId ?? originalId
    if (turn.itemId === latestId) {
      roster.push(
        turn.itemId === originalId ? item : rosterInTurn(item, block, turn, rowsHere?.[0])
      )
    } else if (turn.itemId === originalId || rowsHere) {
      roster.push(rosterInTurn(item, previousRun(block, rowsHere), turn, rowsHere?.[0]))
    }
    missing.delete(block.id)
  }
  return {
    items: [...scoped.filter((item) => !rosterItems.has(item.itemId)), ...roster].sort(
      compareAgentJournalItems
    ),
    missingRoster: missing.size > 0
  }
}

function previousRun(
  block: NativeChatSubagentBlock,
  rows: readonly AgentJournalRenderItem[] | undefined
): NativeChatSubagentBlock {
  const reply = rows?.findLast(
    ({ body }) =>
      body.kind === 'message' && body.role === 'assistant' && nativeChatProseToMarkdown(body.blocks)
  )?.body
  return {
    type: 'subagent',
    id: block.id,
    label: block.label,
    groupId: block.groupId,
    parentId: block.parentId,
    agentType: block.agentType,
    state: 'unverifiable',
    lastMessage: reply?.kind === 'message' ? nativeChatProseToMarkdown(reply.blocks) : undefined
  }
}

function rosterInTurn(
  item: AgentJournalRenderItem,
  block: NativeChatSubagentBlock,
  turn: AgentJournalRenderItem,
  firstRow?: AgentJournalRenderItem
): AgentJournalRenderItem {
  const at = turnOf(item) === turn.itemId ? item : (firstRow ?? turn)
  return {
    ...item,
    itemId: at === item ? item.itemId : `${item.itemId}:turn:${turn.itemId}`,
    sequence: at.sequence,
    sequenceIndex: at.sequenceIndex,
    observedAt: at.observedAt,
    turnScope: { kind: 'turn', turnItemId: turn.itemId },
    body: { kind: 'message', role: 'system', blocks: [{ ...block, groupId: turn.itemId }] }
  }
}
