import { useMemo } from 'react'
import type { Bot } from '../../../../../shared/bot-types'
import type {
  BotGroup,
  BotGroupMessage,
  BotGroupTurn
} from '../../../../../shared/bots/groups/bot-group'
import { isBotGroupPersonPost } from '../../../../../shared/bots/groups/bot-group-turn-takeovers'

export type BotGroupReader = Pick<BotGroupTurn, 'sessionId' | 'agent'> & {
  operationIds: string[]
  /** The room's own person posts among them, which take over a turn they joined. */
  personOperationIds: ReadonlySet<string>
}

/** One reader per member session, with the room operations it ran. */
export function useBotGroupReaders(
  group: Pick<BotGroup, 'hostId' | 'members'> | null | undefined,
  bots: readonly Bot[],
  messages: readonly BotGroupMessage[]
): BotGroupReader[] {
  return useMemo(() => {
    if (!group) {
      return []
    }
    const bySession = new Map<string, BotGroupReader & { personOperationIds: Set<string> }>()
    for (const member of group.members) {
      const bot = bots.find((bot) => bot.id === member.botId && bot.hostId === group.hostId)
      if (bot) {
        bySession.set(member.sessionId, {
          sessionId: member.sessionId,
          agent: bot.agent,
          operationIds: [],
          personOperationIds: new Set()
        })
      }
    }
    for (const message of messages) {
      const person = isBotGroupPersonPost(message)
      for (const turn of message.turns) {
        if (!turn.revoked && !turn.frozenItems && turn.error === undefined) {
          const reader = bySession.get(turn.sessionId)
          const operationIds = reader?.operationIds ?? []
          const personOperationIds = reader?.personOperationIds ?? new Set<string>()
          operationIds.push(turn.operationId)
          if (person) {
            personOperationIds.add(turn.operationId)
          }
          bySession.set(turn.sessionId, {
            sessionId: turn.sessionId,
            agent: turn.agent,
            operationIds,
            personOperationIds
          })
        }
      }
    }
    return [...bySession.values()]
  }, [group, bots, messages])
}
