import { useMemo } from 'react'
import type { Bot } from '../../../../shared/bot-types'
import {
  botGroupOwnerMessageBlocks,
  type BotGroup,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../../../shared/bots/bot-group'
import { isBotGroupPersonPost } from '../../../../shared/bots/bot-group-turn-takeovers'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'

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

export function mergeActiveTurns(
  messages: readonly BotGroupMessage[],
  active: readonly BotGroupMessage[]
) {
  const byId = new Map<string, BotGroupMessage>()
  for (const m of messages) {
    byId.set(m.id, m)
  }
  for (const m of active) {
    const older = byId.get(m.id)
    const fallback =
      older?.turns.filter(
        (t) =>
          !t.sessionId.startsWith('bot-group-member-workspace-') &&
          !t.sessionId.startsWith('bot-workspace-worker-')
      ) ?? []
    byId.set(m.id, { ...m, turns: [...m.turns, ...fallback] })
  }
  return [...byId.values()]
}

export function useBotGroupOwnerRows(messages: readonly BotGroupMessage[]) {
  const ownerRows = useMemo(
    () =>
      new Map(
        messages.flatMap((message): [string, NativeChatMessage][] =>
          message.author.kind === 'owner'
            ? [
                [
                  message.id,
                  {
                    id: message.id,
                    role: 'user',
                    blocks: botGroupOwnerMessageBlocks(message),
                    timestamp: message.createdAt,
                    source: 'transcript',
                    ...(message.automationRun ? { automationRun: message.automationRun } : {})
                  }
                ]
              ]
            : []
        )
      ),
    [messages]
  )
  const ownerRowList = useMemo(() => [...ownerRows.values()], [ownerRows])
  return { ownerRows, ownerRowList }
}

export function countBotGroupTranscriptItems(messages: readonly BotGroupMessage[]): number {
  return messages.reduce(
    (count, message) =>
      count +
      1 +
      message.turns.length +
      (message.remoteAsks?.filter((ask) => ask.reply).length ?? 0),
    0
  )
}

export function resolveGroupComposerAgent(
  chosen: { agent?: string } | undefined,
  readers: readonly BotGroupReader[],
  chosenId: string | undefined
): string {
  return chosen?.agent ?? readers.find((reader) => reader.sessionId === chosenId)?.agent ?? 'claude'
}
