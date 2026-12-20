import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { CodexTurnOrdinals } from '../journal/codex-turn-ordinals'
import { codexRelayContinuedItemId } from '../../app-server/codex-relay-item-continuation'

// Count only messages: resumed history can omit other items and renumber provider IDs.
const CODEX_MESSAGE_ITEM_TYPES = new Set(['userMessage', 'agentMessage'])

export type CodexThreadItem = {
  type: string
  id: string
  [key: string]: unknown
}

export function isCodexMessageItemType(type: string): boolean {
  return CODEX_MESSAGE_ITEM_TYPES.has(type)
}

export function readCodexThreadItem(value: unknown): CodexThreadItem | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const record = value as Record<string, unknown>
  return typeof record.type === 'string' && typeof record.id === 'string'
    ? (record as CodexThreadItem)
    : null
}

/** Separate live/history fallback namespaces because non-message provider IDs can change on resume. */
export function codexItemIdentity(input: {
  threadId: string
  turnId: string | null
  item: CodexThreadItem
  ordinals: CodexTurnOrdinals
  historyImport?: true
}): AgentJournalItemIdentity {
  const { item, turnId } = input
  if (turnId && isCodexMessageItemType(item.type)) {
    // A kept message cut while streaming keeps its number; its continuation takes none of the
    // sequence, so later messages number the same here as in Codex's history after a restart.
    const continued = codexRelayContinuedItemId(item.id)
    const reply = item.type === 'agentMessage' && item.delivery !== 'async'
    if (continued) {
      input.ordinals.ordinalFor(input.threadId, turnId, continued, reply ? 'relay' : 'live')
      return codexNonMessageIdentity(input.threadId, turnId, item.id, input.historyImport)
    }
    return {
      provider: 'codex',
      threadId: input.threadId,
      turnId,
      ordinal: input.ordinals.ordinalFor(input.threadId, turnId, item.id, reply ? 'reply' : 'live')
    }
  }
  return codexNonMessageIdentity(input.threadId, turnId, item.id, input.historyImport)
}

/** One turn's item: Codex can reuse a tool item id in a later turn. */
export function codexTurnItemKey(threadId: string, turnId: string | null, itemId: string): string {
  return JSON.stringify([threadId, turnId, itemId])
}

export function codexNonMessageIdentity(
  threadId: string,
  turnId: string | null,
  itemId: string,
  historyImport?: true
): AgentJournalItemIdentity {
  return {
    provider: 'orca',
    clientMessageId: historyImport
      ? `codex-history-item:${JSON.stringify([1, threadId, turnId, itemId])}`
      : `codex-item:${threadId}:${itemId}`
  }
}
