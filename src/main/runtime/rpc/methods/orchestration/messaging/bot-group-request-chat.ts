// A group member's request lands in the target's chat in the sender's group, never another chat.
import type { GroupPeerScope } from '../../../../../bots/bot-group-peer-requests'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/bot-group'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { botOfSession } from '../../../../../bots/bot-session-tabs'
import { runtimeBotGroups } from '../../../../../bots/bot-group-runtime'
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

/** From outside a room, a member's session takes mail only from the same bot's other chats: how a
 *  bot speaks in its own seat. Another bot, a terminal or an outside process stays out. Checked as
 *  the send starts and again just before it is stored, so a bot that left meanwhile is refused. */
export function assertOwnGroupSeat(
  runtime: OrcaRuntimeService,
  callerSessionId: string | undefined,
  receiving: Pick<ReceivingBot, 'bot' | 'chat' | 'via'>,
  to: string
): void {
  if (!to.includes('bot-group-member-') || isBotGroupMemberSession(callerSessionId)) {
    return
  }
  const callerBot = callerSessionId ? botOfSession(runtime.bots, callerSessionId) : null
  if (callerBot?.id !== receiving.bot.id || receiving.via !== 'address') {
    throw new Error(
      "Group bot sessions accept peer requests only from current members of their own group, or from that same bot's other chats. To post into a room on a schedule, make an automation with --runs-in chat:<member chat>."
    )
  }
  const seat = receiving.chat ? runtimeBotGroups(runtime).store.memberOf(receiving.chat) : null
  if (seat?.member.botId !== callerBot.id) {
    throw new Error('This bot is no longer a member of the group.')
  }
}
