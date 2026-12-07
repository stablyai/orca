// Order by creation sequence then write index, never time: crash recovery can append an earlier provider clock at a later sequence.

import type { AgentJournalPosition, AgentJournalRenderItem } from './agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../lifecycle/provider-switch/agent-session-provider-switch'
import type { NativeChatMessage } from '../../native-chat/native-chat-types'

type PositionedItem = Pick<AgentJournalRenderItem, 'sequence' | 'sequenceIndex'>

/** Above every real item/fork-marker index at `anchorSequence`, before `anchorSequence + 1`. */
export const SWITCH_DIVIDER_SEQUENCE_INDEX = 1_000

/** Keep row identity/order when projection changes shape, such as an answered question. */
export function agentJournalItemRowOrigin(
  item: AgentJournalRenderItem
): Pick<NativeChatMessage, 'id' | 'timestamp' | 'source' | 'journalPosition'> {
  const anchor =
    item.body.kind === 'status' &&
    item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
      ? item.body.harnessSwitch?.anchorSequence
      : undefined
  return {
    id: item.itemId,
    timestamp: item.observedAt,
    source: 'transcript',
    journalPosition:
      anchor !== undefined
        ? { sequence: anchor, index: SWITCH_DIVIDER_SEQUENCE_INDEX }
        : agentJournalItemPosition(item)
  }
}

export function agentJournalItemPosition(item: PositionedItem): AgentJournalPosition {
  return { sequence: item.sequence, index: item.sequenceIndex ?? 0 }
}

export function compareAgentJournalPositions(
  a: AgentJournalPosition,
  b: AgentJournalPosition
): number {
  return a.sequence - b.sequence || a.index - b.index
}

export function compareAgentJournalItems(a: PositionedItem, b: PositionedItem): number {
  return a.sequence - b.sequence || (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0)
}
