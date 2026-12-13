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
    !['grok', 'mistral-vibe', 'opencode', 'opencode2'].includes(identity.agent) ||
    identity.recordId !== `turn-lifecycle:${turn.turnId}`
  ) {
    return false
  }
  const namespace = /^p:([^:]+):[^:]+$/.exec(turn.turnId)?.[1]
  if (namespace === undefined) {
    return false
  }
  if (turn.userItemId === turnItem.itemId) {
    if (identity.agent === 'mistral-vibe') {
      // Before the marker, replay created completed goals in one revision. Live goals open running.
      return (
        turn.replayedGoal === true ||
        (turnItem.revision === 1 &&
          turn.state === 'completed' &&
          turn.completedAt === undefined &&
          turn.outcome === undefined)
      )
    }
    const prefix = `p:${namespace}:${HISTORICAL_FOLLOWUP_TURN_KEY_PREFIX}`
    return turn.turnId.startsWith(prefix) && turn.turnId.length > prefix.length
  }
  const opener = read(turn.userItemId)
  const source = opener && parseAgentJournalItemKey(opener.itemId)
  const prefix = `item:p:${namespace}:${namespace}/`
  const key =
    source?.provider === 'legacy' && source.recordId.startsWith(prefix)
      ? source.recordId.slice(prefix.length)
      : ''
  return (
    opener?.itemId === turn.userItemId &&
    opener.body.kind === 'message' &&
    opener.body.role === 'user' &&
    opener.turnScope?.kind === 'turn' &&
    opener.turnScope.turnItemId === turnItem.itemId &&
    source?.provider === 'legacy' &&
    source.agent === identity.agent &&
    source.sessionId === identity.sessionId &&
    (/^user%3A.+/.test(key) ||
      // Older Vibe replays used the first steer as a goal's opener.
      (identity.agent === 'mistral-vibe' && key.startsWith('user-message%3A%5B')))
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
