import { useMemo } from 'react'
import { shallow } from '@/store/shallow'
import type { Bot } from '#shared/bot-types'
import type { BotGroup, BotGroupMessage, BotGroupTurn } from '#shared/bots/groups/bot-group'
import { isBotGroupPersonPost } from '#shared/bots/groups/bot-group-turn-takeovers'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

type BotGroupReader = Pick<BotGroupTurn, 'sessionId' | 'agent'> & {
  operationIds: string[]
  /** The room's own person posts among them, which take over a turn they joined. */
  personOperationIds: ReadonlySet<string>
  /** The member bot's workspace, where a side chat for it is created. */
  botWorkspaceId?: string
}

// Compare once per room refresh so recipient switches never rescan idle members' histories.
function createReaderProjection() {
  let previous = new Map<string, BotGroupReader>()
  return (next: Map<string, BotGroupReader>) => {
    for (const [id, reader] of next) {
      const last = previous.get(id)
      if (
        last &&
        last.agent === reader.agent &&
        last.botWorkspaceId === reader.botWorkspaceId &&
        shallow(last.operationIds, reader.operationIds) &&
        shallow(last.personOperationIds, reader.personOperationIds)
      ) {
        next.set(id, last)
      }
    }
    previous = next
    return [...next.values()]
  }
}

/** One reader per member session, with the room operations it ran. */
export function useBotGroupReaders(
  group: Pick<BotGroup, 'hostId' | 'members'> | null | undefined,
  bots: readonly Bot[],
  messages: readonly BotGroupMessage[]
): BotGroupReader[] {
  const project = useMemo(() => createReaderProjection(), [])
  return useMemo(() => {
    if (!group) {
      return project(new Map())
    }
    const bySession = new Map<string, BotGroupReader & { personOperationIds: Set<string> }>()
    for (const member of group.members) {
      const bot = bots.find((bot) => bot.id === member.botId && bot.hostId === group.hostId)
      if (bot) {
        bySession.set(member.sessionId, {
          sessionId: member.sessionId,
          agent: bot.agent,
          operationIds: [],
          personOperationIds: new Set(),
          botWorkspaceId: folderWorkspaceKey(bot.folderWorkspaceId)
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
            personOperationIds,
            ...(reader?.botWorkspaceId ? { botWorkspaceId: reader.botWorkspaceId } : {})
          })
        }
      }
    }
    return project(bySession)
  }, [group, bots, messages, project])
}
