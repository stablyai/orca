// Orca's maintenance turns: they hold the chat to themselves while they run (nothing steers into
// them, mail and connector deliveries included) and recovery never continues or resends them.
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalTurnLifecycle
} from './agent-session-journal-types'
import { isRootAgentJournalItem } from './agent-session-journal-producer'
import { readAgentJournalTurn } from '../lifecycle/records/agent-session-turn-record'

/** Whether a message is Orca's memory-save request to a bot. */
export function isBotMemorySaveMessage(body: AgentJournalItemBody | null | undefined): boolean {
  return body?.kind === 'message' && body.origin === 'memory-save'
}

/** Whether the turn this opener started holds the chat to itself. */
export function isJournalExclusiveTurnOpener(
  opener: { body: AgentJournalItemBody } | null | undefined
): boolean {
  return isBotMemorySaveMessage(opener?.body)
}

/** Whether the turn at `items[index]` is Orca's memory save: its row's opener when `bodyOf` can read
 *  it, else the root user message just before it with no other root turn between (a provider that
 *  names its own user item does not carry Orca's origin). Walks back only over that turn's rows. */
export function isMemorySaveTurnAt(
  items: readonly Pick<AgentJournalRenderItem, 'itemId' | 'body' | 'agentId' | 'turnScope'>[],
  index: number,
  turn: Pick<AgentJournalTurnLifecycle, 'userItemId'>,
  bodyOf?: (itemId: string) => AgentJournalItemBody | null | undefined
): boolean {
  if (turn.userItemId !== undefined && isBotMemorySaveMessage(bodyOf?.(turn.userItemId))) {
    return true
  }
  for (let at = index - 1; at >= 0; at -= 1) {
    const item = items[at]
    if (!item || !isRootAgentJournalItem(item)) {
      continue
    }
    if (
      item.itemId === turn.userItemId ||
      (item.body.kind === 'message' &&
        item.body.role === 'user' &&
        // A message steered into a running turn opened none.
        item.turnScope?.kind !== 'turn')
    ) {
      return isBotMemorySaveMessage(item.body)
    }
    if (readAgentJournalTurn(item.body)) {
      return false
    }
  }
  return false
}
