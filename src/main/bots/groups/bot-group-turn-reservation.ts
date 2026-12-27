import {
  botGroupContext,
  type BotGroup,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../../shared/bots/groups/bot-group'
import type { Bot } from '../../../shared/bot-types'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { completedGroupReplies } from './bot-group-completed-replies'
import { groupMemberSessionAgent } from './bot-group-member-agent'
import type { BotGroupRuntime } from './bot-group-runtime'
import { placeRemoteAnswers } from './bot-group-remote-answers'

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
  isCurrent: () => boolean = () => true
): Promise<{
  turns: BotGroupTurn[]
  contexts: Map<string, string>
  history: BotGroupMessage[]
  completed: Awaited<ReturnType<typeof completedGroupReplies>>
}> {
  const read = () => groups.store.roomMessages(group.id, threadId, 40)
  const appended = groups.store.watchAppends()
  const page = read()
  const neverReached = new Set<string>()
  const completed = await completedGroupReplies(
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
  const turns = botIds.flatMap((botId) => {
    const bot = bots.find((bot) => bot.id === botId)
    const member = group.members.find((member) => member.botId === botId)
    if (!bot || !member) {
      return []
    }
    const operationId = operationIdOf(botId) ?? mintAgentSessionOperationId(Date.now())
    contexts.set(operationId, botGroupContext(history, completed, member, neverReached))
    const priorTurnAgent = page
      .findLast((message) =>
        message.turns.some((turn) => !turn.revoked && turn.sessionId === member.sessionId)
      )
      ?.turns.findLast((turn) => !turn.revoked && turn.sessionId === member.sessionId)?.agent
    const { name: botName, avatar, avatarColor, avatarOutfit } = bot
    return [
      {
        operationId,
        botId,
        botName,
        avatar,
        ...(avatarColor ? { avatarColor } : {}),
        ...(avatarOutfit ? { avatarOutfit } : {}),
        agent: groupMemberSessionAgent(member, priorTurnAgent ?? bot.agent),
        sessionId: member.sessionId,
        placed: true as const
      }
    ]
  })
  return { turns, contexts, history, completed }
}
