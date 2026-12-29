import type { AutomationBotTarget } from '../../../../../shared/automations/automation-definition'
import { botOfSession } from '../../../../bots/chats/bot-session-tabs'
import { botGroupRoomChat } from '../../../../bots/groups/bot-group-automation-run'
import { runtimeBotGroups } from '../../../../bots/groups/bot-group-runtime'
import {
  botGroupRoomSeatOfTarget,
  isBotGroupMemberSession
} from '../../../../../shared/bots/groups/bot-group'
import { runtimeChatHost } from '../../../../external-conversations/external-conversation-chat'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { InvalidArgumentError, type RpcContext } from '../../core'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import { memberInTurn, turnHasTeamMember } from '../bots/access/member-turn'
import { callerBotChat } from '../bots/chats/chat-list'
import { botHomeOfChat } from '../../../../bots/access/bot-conversation-acts-for'

const GROUP_ROOM_SEAT_AUTOMATION_REFUSAL =
  "Only the human owner or that seat's own bot can schedule or edit an automation that runs in a group room seat. Do it in the Orca app as the human owner, or from that bot's own chats."

/** Group room runs post as the owner, so only the human owner or that seat's own bot may schedule or edit them. */
export async function assertBotGroupRoomAutomationCaller(
  target: AutomationBotTarget | undefined,
  caller: string | undefined,
  context: Pick<RpcContext, 'caller' | 'runtime'>
): Promise<void> {
  const seat = botGroupRoomSeatOfTarget(target)
  if (!target || !seat) {
    return
  }
  if (context.caller !== undefined && !isAgentRpcCaller(context.caller)) {
    return
  }
  if (
    !target.home &&
    context.caller?.kind === 'local-cli' &&
    caller !== undefined &&
    (await isSeatBotChat(context.runtime, target.botId, seat, caller))
  ) {
    return
  }
  throw new InvalidArgumentError(GROUP_ROOM_SEAT_AUTOMATION_REFUSAL)
}

/** `caller` is the seat itself or one of its bot's owner chats (another room's seat is not),
 *  without a team Member in the turn, and the bot still sits in that room. */
async function isSeatBotChat(
  runtime: OrcaRuntimeService,
  botId: string,
  seat: string,
  caller: string
): Promise<boolean> {
  if (botGroupRoomChat(runtimeBotGroups(runtime), { id: botId }, seat) === null) {
    return false
  }
  if (caller !== seat) {
    const bot = isBotGroupMemberSession(caller)
      ? null
      : botOfSession(runtime.parts.bots.records, caller)
    if (bot?.id !== botId || botHomeOfChat(runtime, bot, caller) !== 'owner') {
      return false
    }
  }
  return !(await turnHasTeamMember(runtime, caller, botId))
}

/** An automation made from a teammate's chat of its agent, or in a turn a team Member has a part in, is
 *  theirs, whatever it runs in: stamped with their account, so its runs use their Home and act for
 *  them. The owner's are left as they are. */
export async function withCallerHome(
  runtime: OrcaRuntimeService,
  caller: string | undefined,
  target: AutomationBotTarget
): Promise<AutomationBotTarget> {
  const bot = caller ? botOfSession(runtime.parts.bots.records, caller) : null
  if (!caller || botGroupRoomSeatOfTarget(target) || bot?.id !== target.botId) {
    return target
  }
  const home = (await memberInTurn(runtime, caller, bot.id)) ?? botHomeOfChat(runtime, bot, caller)
  return home === 'owner' ? target : { ...target, home: home.accountId }
}

/**
 * With no --runs-in, a wait or recurring automation made from one of its agent's chats other than a
 * Home Chat runs in that chat, whoever asked. Gone by the time it runs, it runs in the Home Chat of
 * the person it is for.
 * A wait a thread's turn made answers in that thread, as that turn's workers report there. One
 * made from a group room the bot is a member of runs in that room, and is refused once it left.
 */
export async function targetInCallerChat(
  runtime: OrcaRuntimeService,
  caller: string | undefined,
  target: AutomationBotTarget,
  once: boolean
): Promise<AutomationBotTarget> {
  // A recurring thread answer or own agent needs a new conversation; a wait runs in the chat that made it.
  const movable = once
    ? target.runsIn === 'chat'
    : target.runsIn === 'new' && target.resultsTo !== 'thread' && !target.agentSetup
  if (!caller || target.chat || !movable) {
    return target
  }
  if (isBotGroupMemberSession(caller)) {
    const room = botGroupRoomChat(runtimeBotGroups(runtime), { id: target.botId }, caller)
    return room ? { ...target, runsIn: 'chat', chat: { sessionId: caller } } : target
  }
  const bot = botOfSession(runtime.parts.bots.records, caller)
  if (bot?.id !== target.botId) {
    return target
  }
  const chat = await callerBotChat(runtime, bot, caller)
  if (!chat) {
    return target
  }
  const toConversation =
    once &&
    runtime.parts.bots
      .getExternalConversationSeam()
      ?.conversationTurn(runtimeChatHost(runtime), chat.sessionId)
  return {
    ...target,
    runsIn: 'chat',
    chat: { sessionId: chat.id, homeIfGone: true, ...(toConversation ? { toConversation } : {}) }
  }
}
