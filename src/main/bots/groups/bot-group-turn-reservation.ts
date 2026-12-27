import {
  botGroupContext,
  type BotGroup,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../../shared/bots/groups/bot-group'
import type { Bot } from '../../../shared/bot-types'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { completedGroupReplies } from './bot-group-completed-replies'
import type { BotGroupRuntime } from './bot-group-runtime'
import { collectRemoteAnswers } from './bot-group-remote-answers'

/** One turn per bot in `botIds` that is a member, each with the room history its session has not
 *  seen (remote members' answers included), owed until native admission; and that history. */
export async function reserveGroupTurns(
  groups: BotGroupRuntime,
  group: BotGroup,
  threadId: string | undefined,
  bots: readonly Bot[],
  botIds: readonly string[],
  /** A turn's own operation id, such as an automation run's derived message id. */
  operationIdOf: (botId: string) => string | undefined = () => undefined,
  handoff?: {
    isCurrent: () => boolean
    operationId: string
    author: BotGroupMessage['author']
    excerpt: (botId: string, limit: number, answer?: string) => string
  }
): Promise<{
  turns: BotGroupTurn[]
  contexts: Map<string, string>
  history: BotGroupMessage[]
  completed: Map<string, string>
}> {
  const isCurrent = handoff?.isCurrent ?? (() => true)
  const page = groups.store.roomMessages(group.id, threadId, 40)
  const neverReached = new Set<string>()
  const { completed, answers } = await completedGroupReplies(
    groups,
    page,
    { groupId: group.id, threadId },
    isCurrent,
    neverReached
  )
  const contexts = new Map<string, string>()
  if (!isCurrent()) {
    return { turns: [], contexts, history: [], completed }
  }
  // Remote answers are merged after that read, so one that arrived during it is in this context.
  const history = collectRemoteAnswers(groups, page)
  // A peer can answer while we wait for another member's journal.
  const answer = handoff && answers.get(handoff.operationId)
  const turns = botIds.flatMap((botId) => {
    const bot = bots.find((bot) => bot.id === botId)
    const member = group.members.find((member) => member.botId === botId)
    if (!bot || !member) {
      return []
    }
    const operationId = operationIdOf(botId) ?? mintAgentSessionOperationId(Date.now())
    contexts.set(
      operationId,
      botGroupContext(history, completed, member, {
        neverReached,
        briefHistory: group.briefHistory,
        naming:
          group.briefHistory && handoff
            ? {
                operationId: handoff.operationId,
                author: handoff.author,
                excerpt: (limit, unread) =>
                  handoff.excerpt(botId, limit, unread ? answer : undefined)
              }
            : undefined
      })
    )
    const { name: botName, avatar, avatarColor, avatarOutfit, agent } = bot
    return [
      {
        operationId,
        botId,
        botName,
        avatar,
        ...(avatarColor ? { avatarColor } : {}),
        ...(avatarOutfit ? { avatarOutfit } : {}),
        agent,
        sessionId: member.sessionId,
        placed: true as const
      }
    ]
  })
  return { turns, contexts, history, completed }
}
