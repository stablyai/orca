// Which agent a room turn is stamped with: expected when it is reserved, read once it ended.
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { parseAgentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { isBotAgent, type BotAgent } from '#shared/bot-types'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { botSessionAgent } from '../turns/bot-preamble'

/** The agent a member's next message runs on: the pick its chat holds, else the assistant's newly
 *  saved agent, else the chat's own, which a command always runs on. */
export function groupMemberTurnAgent(
  sessionId: string,
  botAgent: BotAgent,
  isCommand = false
): BotAgent {
  const deps = getStructuredAgentSessionHost()?.deps
  const record = deps?.store.getRecord(sessionId)
  const next =
    record && !isCommand
      ? (record.stagedTargetSelection ?? deps?.resolveDefaultTargetSelection?.(record))
      : undefined
  return botSessionAgent(botAgent, next?.agent ?? record?.provider)
}

/** The agent an ended turn's row names; a command's row names none, and ran on the agent of the
 *  turn before it, since a command never switches. */
export function groupTurnRanOn(
  items: readonly AgentJournalRenderItem[],
  turnItemId: string
): BotAgent | undefined {
  const turnIds = items.flatMap(({ itemId, body }) => (body.kind === 'turn' ? [itemId] : []))
  for (const itemId of turnIds.slice(0, turnIds.indexOf(turnItemId) + 1).toReversed()) {
    const row = parseAgentJournalItemKey(itemId)
    if (row?.provider === 'legacy' && isBotAgent(row.agent)) {
      return row.agent
    }
  }
  return undefined
}
