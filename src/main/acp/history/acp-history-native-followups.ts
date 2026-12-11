import { createHash } from 'node:crypto'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentJournalTurnBody } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  HISTORICAL_FOLLOWUP_TURN_PREFIX,
  isHistoricalFollowupTurnItemId
} from '../../native-chat/agent-session-timeline/provider-timeline-history'
import {
  createLegacyProviderTimelineIdentityScheme,
  providerTimelineKeyPart
} from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import { providerKey } from '../../native-chat/agent-session-timeline/provider-timeline-rows'
import type { AcpHistoryItem } from './acp-history-journal-overlay'
import type { AcpHistoryScope } from './acp-history-translation'
import { acpHistoryHasOutput } from './acp-history-turn-content'
import {
  acpScopedAdoptedRecordIds,
  type AcpHistoryCandidate,
  type AcpHistoryReadJournal
} from './acp-history-turn-matching'

// Only provider-keyed, turn-independent outputs agree in identity between live runs and replay.
const FOLLOWUP_RECORD_PREFIXES = [
  'message:',
  'tool:',
  'diff:',
  'background-task:',
  'subagent-result:'
].map((prefix) => providerTimelineKeyPart(prefix))

export function acpNativeFollowupItems(
  scope: AcpHistoryScope,
  candidate: AcpHistoryCandidate,
  journal: AcpHistoryReadJournal,
  check: () => void
): AcpHistoryItem[] {
  if (
    scope.identity !== 'user-message-id' ||
    acpScopedAdoptedRecordIds(
      candidate.source.messageIds,
      scope.agent,
      scope.providerSessionId,
      candidate.source.turn
    ).some((id) => journal.adopted.has(id))
  ) {
    return []
  }
  const ns = providerTimelineKeyPart(scope.providerSessionId)
  const itemPrefix = `item:p:${ns}:${ns}/`
  const missing: AcpHistoryItem[] = []
  let precedingTurnItemId: string | null = null
  for (const item of candidate.items) {
    check()
    if (
      !acpHistoryHasOutput(item.body) ||
      item.identity.provider !== 'legacy' ||
      !item.identity.recordId.startsWith(itemPrefix)
    ) {
      continue
    }
    const key = item.identity.recordId.slice(itemPrefix.length)
    if (!FOLLOWUP_RECORD_PREFIXES.some((prefix) => key.startsWith(prefix))) {
      continue
    }
    const placement = journal.placement(agentJournalItemKey(item.identity))
    if (placement === null) {
      missing.push(item)
    } else if (missing.length === 0) {
      precedingTurnItemId = placement.turnItemId
    }
  }
  const first = missing[0]
  if (!first) {
    return []
  }
  // Resume an interrupted multi-batch follow-up under its own heading when no later turn intervened.
  if (
    precedingTurnItemId !== null &&
    precedingTurnItemId === journal.latestTurnItemId &&
    journal.selfOpenedTurns.has(precedingTurnItemId) &&
    isHistoricalFollowupTurnItemId(precedingTurnItemId, scope)
  ) {
    const turnItemId = precedingTurnItemId
    return missing.map((item) => ({ ...item, turnScope: { kind: 'turn' as const, turnItemId } }))
  }
  const digest = createHash('sha256')
    .update(JSON.stringify([candidate.source.turn, agentJournalItemKey(first.identity)]))
    .digest('hex')
    .slice(0, 24)
  const scheme = createLegacyProviderTimelineIdentityScheme({
    agent: scope.agent,
    sessionId: scope.sessionId
  })
  const address = {
    namespace: scope.providerSessionId,
    key: providerKey(`${HISTORICAL_FOLLOWUP_TURN_PREFIX}${digest}`)
  }
  const turnIdentity = scheme.turn(address)
  const turnItemId = agentJournalItemKey(turnIdentity)
  const turnMutation: AcpHistoryItem = {
    kind: 'item',
    identity: turnIdentity,
    body: agentJournalTurnBody({
      turnId: scheme.turnId(address),
      state: 'completed',
      userItemId: turnItemId
    }),
    turnScope: { kind: 'thread' as const }
  }
  return [
    turnMutation,
    ...missing.map((item) => ({ ...item, turnScope: { kind: 'turn' as const, turnItemId } }))
  ]
}
