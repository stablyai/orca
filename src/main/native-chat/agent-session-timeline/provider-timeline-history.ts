import { parseAgentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { providerTimelineKeyPart } from './provider-timeline-identity'

type ItemReader = (itemId: string) => AgentJournalRenderItem | null

export const HISTORICAL_FOLLOWUP_TURN_PREFIX = 'history-followup:'
const HISTORICAL_FOLLOWUP_TURN_KEY_PREFIX = providerTimelineKeyPart(HISTORICAL_FOLLOWUP_TURN_PREFIX)

export function isHistoricalFollowupTurnItemId(
  itemId: string,
  scope: { agent: string; sessionId: string; providerSessionId: string }
): boolean {
  const identity = parseAgentJournalItemKey(itemId)
  const prefix = `turn-lifecycle:p:${providerTimelineKeyPart(scope.providerSessionId)}:${HISTORICAL_FOLLOWUP_TURN_KEY_PREFIX}`
  return (
    identity?.provider === 'legacy' &&
    identity.agent === scope.agent &&
    identity.sessionId === scope.sessionId &&
    identity.recordId.startsWith(prefix) &&
    identity.recordId.length > prefix.length
  )
}

/** Only replay produces this reciprocal generated-user/turn relation or a catch-up followup turn. */
export function isHistoricalProviderTimelineItem(
  item: AgentJournalRenderItem,
  read: ItemReader
): boolean {
  const turnItem = readAgentJournalTurn(item.body)
    ? item
    : item.turnScope?.kind === 'turn'
      ? read(item.turnScope.turnItemId)
      : null
  const turn = readAgentJournalTurn(turnItem?.body)
  const identity = turnItem && parseAgentJournalItemKey(turnItem.itemId)
  if (
    !turnItem ||
    !turn?.userItemId ||
    identity?.provider !== 'legacy' ||
    !['grok', 'opencode', 'opencode2', 'trae'].includes(identity.agent) ||
    identity.recordId !== `turn-lifecycle:${turn.turnId}`
  ) {
    return false
  }
  const namespace = /^p:([^:]+):[^:]+$/.exec(turn.turnId)?.[1]
  if (namespace === undefined) {
    const opener = identity.agent === 'trae' ? read(turn.userItemId) : null
    const source = opener && parseAgentJournalItemKey(opener.itemId)
    return Boolean(
      opener?.itemId === turn.userItemId &&
      opener.body.kind === 'message' &&
      opener.body.role === 'user' &&
      opener.turnScope?.kind === 'turn' &&
      opener.turnScope.turnItemId === turnItem.itemId &&
      source?.provider === 'legacy' &&
      source.agent === identity.agent &&
      source.sessionId === identity.sessionId
    )
  }
  if (turn.userItemId === turnItem.itemId) {
    const prefix = `p:${namespace}:${HISTORICAL_FOLLOWUP_TURN_KEY_PREFIX}`
    return turn.turnId.startsWith(prefix) && turn.turnId.length > prefix.length
  }
  const opener = read(turn.userItemId)
  const source = opener && parseAgentJournalItemKey(opener.itemId)
  return (
    opener?.itemId === turn.userItemId &&
    opener.body.kind === 'message' &&
    opener.body.role === 'user' &&
    opener.turnScope?.kind === 'turn' &&
    opener.turnScope.turnItemId === turnItem.itemId &&
    source?.provider === 'legacy' &&
    source.agent === identity.agent &&
    source.sessionId === identity.sessionId &&
    source.recordId.startsWith(`item:p:${namespace}:${namespace}/user%3A`) &&
    source.recordId.length > `item:p:${namespace}:${namespace}/user%3A`.length
  )
}

export function providerTimelineExecutionItems(
  items: readonly AgentJournalRenderItem[]
): AgentJournalRenderItem[] {
  const byId = new Map(items.map((item) => [item.itemId, item]))
  return items.filter(
    (item) => !isHistoricalProviderTimelineItem(item, (key) => byId.get(key) ?? null)
  )
}
