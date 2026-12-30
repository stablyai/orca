// A group member can reach its own owner chats, but another bot only in the same room.
import type { GroupPeerScope } from '../../../../../bots/groups/bot-group-peer-requests'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/groups/bot-group'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { loadedBotGroups } from '../../../../../bots/groups/bot-group-runtime-registry'
import {
  botHomeOfChat,
  readBotConversationActsFor
} from '../../../../../bots/access/bot-conversation-acts-for'
import { actsForOwner } from '#shared/bots/access/bot-acts-for'
import type { ReceivingBot } from './bot-recipient'
import type { SendBotRequestArgs } from './bot-request-send-args'
import { isStructuredWorkerSession } from '../../../../orchestration/addressing/orchestration-party'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { toOtherChat } from './bot-chat-self-mail'

/** Only a seat itself may explicitly name another of its bot's chats with its owner. */
export function isOwnOwnerChat(args: SendBotRequestArgs): boolean {
  const { runtime, db, acting, receiving, params } = args
  const { chat } = receiving
  if (
    !chat ||
    !params.chat ||
    args.chatPicked ||
    isBotGroupMemberSession(chat) ||
    !isBotGroupMemberSession(acting.sessionId) ||
    acting.bot?.id !== receiving.bot.id ||
    acting.worker ||
    args.pairedDevice ||
    args.pairedSender ||
    (params.type !== 'question' && params.type !== 'handoff')
  ) {
    return false
  }
  const bot = botOfSession(runtime.parts.bots.records, chat)
  return bot?.id === acting.bot.id && isOwnerChat(runtime, db, bot, chat)
}

export function isOwnerChat(
  runtime: OrcaRuntimeService,
  db: SendBotRequestArgs['db'],
  bot: ReceivingBot['bot'],
  chat: NonNullable<ReceivingBot['chat']>
): boolean {
  const root = canonicalOrcaSessionId(chat)
  if (isBotGroupMemberSession(root) || isStructuredWorkerSession(chat, db)) {
    return false
  }
  const recorded = readBotConversationActsFor(runtime, root, db)
  return (
    (!recorded || actsForOwner(recorded.actsFor)) && botHomeOfChat(runtime, bot, chat) === 'owner'
  )
}

/** A chat picked for the sender (an item's or a maker comment's) still goes to the group. */
export function groupRequestChat(
  groupScope: Pick<GroupPeerScope, 'source' | 'target'> | null,
  { receiving, chatPicked }: SendBotRequestArgs,
  ownChat: boolean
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
  if (
    ownChat &&
    groupScope.source.sessionId === groupScope.target.sessionId &&
    groupScope.source.botId === receiving.bot.id
  ) {
    return receiving.chat
  }
  if (receiving.chat && !chatPicked && toOtherChat(receiving, groupScope.target.sessionId)) {
    throw new OrchestrationError(
      'invalid_argument',
      "From this room you can reach its members' seats, or ask or hand off to your own bot's chats with its owner. Nothing was sent."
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
