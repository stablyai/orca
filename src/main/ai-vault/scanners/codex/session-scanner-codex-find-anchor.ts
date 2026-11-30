import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { encodeCodexFindAnchor } from '../../../../shared/native-chat/find/codex-find-anchor'
import { extractString } from '../../../../shared/text/trimmed-string'
import { asRecord } from '../../parsing/session-record-fields'

export type CodexFindTurn = {
  turnId: string
  threadId: string
  ordinals: Map<string, number>
}

export function codexFindTurn(
  payload: Record<string, unknown>,
  threadId: string
): CodexFindTurn | null {
  const turnId = extractString(payload.turn_id)
  return turnId
    ? { turnId, threadId: extractString(payload.thread_id) ?? threadId, ordinals: new Map() }
    : null
}

export function codexFindMessageAnchor(
  turn: CodexFindTurn | null,
  payload: Record<string, unknown>
): string | null {
  const item = asRecord(payload.item)
  const itemId = extractString(item?.id)
  if (!itemId || !turn || extractString(payload.turn_id) !== turn.turnId) {
    return itemId
  }
  if (
    item?.type !== 'UserMessage' &&
    item?.type !== 'user_message' &&
    item?.type !== 'AgentMessage' &&
    item?.type !== 'agent_message'
  ) {
    return itemId
  }
  let ordinal = turn.ordinals.get(itemId)
  if (ordinal === undefined) {
    if (turn.ordinals.size >= 4096) {
      return itemId
    }
    ordinal = turn.ordinals.size
    turn.ordinals.set(itemId, ordinal)
  }
  return encodeCodexFindAnchor(
    itemId,
    agentJournalItemKey({
      provider: 'codex',
      threadId: turn.threadId,
      turnId: turn.turnId,
      ordinal
    })
  )
}
