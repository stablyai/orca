// A group member's request lands in the target's chat in the sender's group, never another chat.
import type { GroupPeerScope } from '../../../../../bots/groups/bot-group-peer-requests'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/groups/bot-group'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { loadedBotGroups } from '../../../../../bots/groups/bot-group-runtime-registry'
import { botHomeOfChat } from '../../../../../bots/access/bot-conversation-acts-for'
import { toOtherChat } from './bot-chat-self-mail'
import type { ReceivingBot } from './bot-recipient'

/** The chat a request lands in: the chat it names (null: none), or for a group member the target's
 *  chat in its group. Refuses `--chat new` there, and a chat the sender named (by `--chat` or address)
 *  other than that one. A chat picked for the sender (`--item`'s, a maker comment's) still goes to
 *  the group. */
export function groupRequestChat(
  groupScope: Pick<GroupPeerScope, 'target'> | null,
  { receiving, chatPicked }: { receiving: ReceivingBot; chatPicked?: boolean },
  targetName: string
): string | null {
  if (!groupScope) {
    return receiving.chat
  }
  if (receiving.newChat) {
    throw new OrchestrationError(
      'invalid_argument',
      "A group's bots answer in the group's own chats, so send it again without --chat new."
    )
  }
  // The named chat is one of the target's, so any chat but its group member session is outside.
  if (receiving.chat && !chatPicked && toOtherChat(receiving, groupScope.target.sessionId)) {
    throw new OrchestrationError(
      'invalid_argument',
      `That chat is ${targetName}'s outside this room, and from here only ${targetName}'s chat in this room can be reached. Nothing was sent.`
    )
  }
  return groupScope.target.sessionId
}

/** From outside a room, a member's session takes mail only from the same bot's own owner chats: how a
 *  bot speaks in its own seat. Another bot, a teammate's chat, a worker, a terminal or an outside
 *  process stays out, by the seat's address or by a Run its chat coordinates. `loadGroupMember` for
 *  the seat comes first, so its room can be read here. */
export function assertOwnGroupSeat(
  runtime: OrcaRuntimeService,
  callerSessionId: string | null | undefined,
  { bot, chat }: Pick<ReceivingBot, 'bot' | 'chat'>
): void {
  if (!isBotGroupMemberSession(chat) || isBotGroupMemberSession(callerSessionId)) {
    return
  }
  const callerBot = callerSessionId
    ? botOfSession(runtime.parts.bots.records, callerSessionId)
    : null
  if (
    !callerSessionId ||
    callerBot?.id !== bot.id ||
    botHomeOfChat(runtime, callerBot, callerSessionId) !== 'owner'
  ) {
    throw new Error(
      "Group bot sessions accept peer requests only from current members of their own group, or from that same bot's own chats with its owner. To post into a room on a schedule, its owner or that bot can make an automation with --runs-in chat:<member chat>."
    )
  }
  const seat = loadedBotGroups(runtime)?.store.memberOf(chat)
  if (seat?.member.botId !== bot.id) {
    throw new Error('This bot is no longer a member of the group.')
  }
}
