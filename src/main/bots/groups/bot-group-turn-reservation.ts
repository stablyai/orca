import {
  botGroupContext,
  type BotGroup,
  type BotGroupMessage,
  type BotGroupNamingReply,
  type BotGroupTurn
} from '#shared/bots/groups/bot-group'
import type { Bot } from '#shared/bot-types'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { completedGroupReplies } from './bot-group-completed-replies'
import type { BotGroupRuntime } from './bot-group-runtime'
import { placeRemoteAnswers } from './bot-group-remote-answers'

type ReservationOptions = {
  /** A turn's own operation id, such as an automation run's derived message id. */
  operationIdOf?: (botId: string) => string | undefined
  isCurrent?: () => boolean
  handoff?: {
    operationId: string
    author: BotGroupMessage['author']
    excerpt: (id: string, limit: number, answer?: string, mask?: (text: string) => string) => string
  }
}

/** One turn per bot in `botIds` that is a member, each with the room history its session has not
 *  seen (remote members' answers included), owed until native admission; and that history. */
export async function reserveGroupTurns(
  groups: BotGroupRuntime,
  group: BotGroup,
  threadId: string | undefined,
  bots: readonly Bot[],
  botIds: readonly string[],
  { operationIdOf, isCurrent = () => true, handoff }: ReservationOptions = {}
): Promise<{
  turns: BotGroupTurn[]
  contexts: Map<string, string>
  history: BotGroupMessage[]
  completed: Map<string, string>
  naming?: (id: string) => BotGroupNamingReply
}> {
  const read = () => groups.store.roomMessages(group.id, threadId, 40)
  const appended = groups.store.watchAppends()
  const page = read()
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
  // Remote answers that arrived during that read are in this context, also as newer lines.
  const history = placeRemoteAnswers(groups, page).outdated || appended() ? read() : page
  // A peer can answer while we wait for another member's journal.
  const answer = handoff && answers.get(handoff.operationId)
  const naming = handoff
    ? (id: string): BotGroupNamingReply => ({
        operationId: handoff.operationId,
        author: handoff.author,
        excerpt: (limit, unread, mask) =>
          handoff.excerpt(id, limit, unread ? answer : undefined, mask)
      })
    : undefined
  const turns = botIds.flatMap((botId) => {
    const bot = bots.find((bot) => bot.id === botId)
    const member = group.members.find((member) => member.botId === botId)
    if (!bot || !member) {
      return []
    }
    const operationId = operationIdOf?.(botId) ?? mintAgentSessionOperationId(Date.now())
    contexts.set(
      operationId,
      botGroupContext(history, completed, member, {
        neverReached,
        briefHistory: group.briefHistory,
        naming: naming?.(botId)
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
  return { turns, contexts, history, completed, naming }
}
