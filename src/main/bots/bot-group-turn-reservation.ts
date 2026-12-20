import {
  botGroupContext,
  type BotGroup,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../shared/bots/bot-group'
import type { Bot } from '../../shared/bot-types'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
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
  isCurrent: () => boolean = () => true
): Promise<{
  turns: BotGroupTurn[]
  contexts: Map<string, string>
  history: BotGroupMessage[]
  completed: Awaited<ReturnType<typeof completedGroupReplies>>
}> {
  // Skip display-only notices before applying the 40-message context cap so notices never push out real turns.
  const collected: BotGroupMessage[] = []
  let beforeSequence = Number.MAX_SAFE_INTEGER
  for (let pages = 0; pages < 20 && collected.length < 40; pages += 1) {
    const batch = groups.store.roomMessages(group.id, threadId, 40, beforeSequence)
    if (batch.length === 0) {
      break
    }
    collected.unshift(...batch.filter((message) => message.author.kind !== 'notice'))
    if (batch.length < 40) {
      break
    }
    beforeSequence = batch[0]!.sequence
  }
  const page = collected.slice(-40)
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
  // Remote answers are merged after that read, so one that arrived during it is in this context.
  const history = collectRemoteAnswers(groups, page)
  const turns = botIds.flatMap((botId) => {
    const bot = bots.find((bot) => bot.id === botId)
    const member = group.members.find((member) => member.botId === botId)
    if (!bot || !member) {
      return []
    }
    const operationId = operationIdOf(botId) ?? mintAgentSessionOperationId(Date.now())
    contexts.set(operationId, botGroupContext(history, completed, member, neverReached))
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
        sessionId: member.sessionId
      }
    ]
  })
  return { turns, contexts, history, completed }
}
