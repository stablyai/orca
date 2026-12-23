import type {
  AutomationBotTarget,
  AutomationPrecheck
} from '../../../../../shared/automations/automation-definition'
import { deliverOnlyValidationError } from '../../../../../shared/automations/deliver-only'
import { botOfSession } from '../../../../bots/bot-session-tabs'
import { botGroupRoomChat } from '../../../../bots/bot-group-automation-run'
import { runtimeBotGroups } from '../../../../bots/bot-group-runtime'
import {
  botGroupRoomSeatOfTarget,
  isBotGroupMemberSession
} from '../../../../../shared/bots/bot-group'
import { runtimeChatHost } from '../../../../external-conversations/external-conversation-chat'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { InvalidArgumentError, type RpcContext } from '../../core'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import { callerBotChat } from '../bots-chats'
import { botHomeOfChat } from '../../../../bots/bot-conversation-acts-for'

const GROUP_ROOM_SEAT_AUTOMATION_REFUSAL =
  "Only the human owner or that seat's own bot can schedule or edit an automation that runs in a group room seat. Do it in the Orca app as the human owner, or from that bot's own chats."

const DELIVER_ONLY_OWNER_REFUSAL =
  'Only the human owner can enable or edit deliver-only bot automations.'

/** Enforces owner-only enablement/mutation and fixed-destination/precheck invariants for deliver-only automations (#70732). */
export function assertDeliverOnlyAutomationPolicy(input: {
  nextBot: AutomationBotTarget | undefined
  currentBot?: AutomationBotTarget | undefined
  hasPrecheck: boolean
  caller: string | undefined
  context: Pick<RpcContext, 'caller' | 'plugin'>
}): void {
  const { nextBot, currentBot, hasPrecheck, caller, context } = input
  if (nextBot?.deleteChatAfterRun && nextBot.runsIn === 'chat') {
    throw new InvalidArgumentError(
      '--delete-chat-after-run applies only to automations that start a new or hidden chat.'
    )
  }
  const touchesDeliverOnly =
    nextBot?.deliverOnly?.enabled === true ||
    currentBot?.deliverOnly?.enabled === true ||
    nextBot?.deliverOnly !== undefined
  if (!touchesDeliverOnly) {
    return
  }
  if (
    context.plugin !== undefined ||
    caller !== undefined ||
    (context.caller?.kind === 'paired-device' && context.caller.agent === true) ||
    context.caller === undefined
  ) {
    throw new InvalidArgumentError(DELIVER_ONLY_OWNER_REFUSAL)
  }
  if (nextBot?.deliverOnly?.enabled) {
    const error = deliverOnlyValidationError({
      deliverOnly: nextBot.deliverOnly,
      resultsTo: nextBot.resultsTo,
      hasPrecheck
    })
    if (error) {
      throw new InvalidArgumentError(error)
    }
  }
}

export function effectivePrecheckPresent(
  next: AutomationPrecheck | null | undefined,
  current: AutomationPrecheck | null | undefined
): boolean {
  return Boolean(next === undefined ? current : next)
}

/** Group room runs post as the owner, so only the human owner or that seat's own bot may schedule or edit them. */
export function assertBotGroupRoomAutomationCaller(
  target: AutomationBotTarget | undefined,
  caller: string | undefined,
  context: Pick<RpcContext, 'caller' | 'runtime'>
): void {
  const seat = botGroupRoomSeatOfTarget(target)
  if (!target || !seat) {
    return
  }
  if (context.caller !== undefined && !isAgentRpcCaller(context.caller)) {
    return
  }
  if (
    context.caller?.kind === 'local-cli' &&
    caller !== undefined &&
    isSeatBotChat(context.runtime, target.botId, seat, caller)
  ) {
    return
  }
  throw new InvalidArgumentError(GROUP_ROOM_SEAT_AUTOMATION_REFUSAL)
}

/** `caller` is the seat itself or one of its bot's owner chats (another room's seat is not), and the bot still sits in that room. */
function isSeatBotChat(
  runtime: OrcaRuntimeService,
  botId: string,
  seat: string,
  caller: string
): boolean {
  if (botGroupRoomChat(runtimeBotGroups(runtime), { id: botId }, seat) === null) {
    return false
  }
  if (caller === seat) {
    return true
  }
  const bot = isBotGroupMemberSession(caller) ? null : botOfSession(runtime.bots, caller)
  return bot?.id === botId && botHomeOfChat(runtime, bot, caller) === 'owner'
}

/** An automation made from a teammate's chat of its agent is theirs, whatever it runs in: stamped with
 *  their account, so its runs use their Home and act for them. The owner's are left as they are. */
export function withCallerHome(
  runtime: OrcaRuntimeService,
  caller: string | undefined,
  target: AutomationBotTarget
): AutomationBotTarget {
  const bot = caller ? botOfSession(runtime.bots, caller) : null
  if (!caller || bot?.id !== target.botId) {
    return target
  }
  const home = botHomeOfChat(runtime, bot, caller)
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
  const bot = botOfSession(runtime.bots, caller)
  if (bot?.id !== target.botId) {
    return target
  }
  const chat = await callerBotChat(runtime, bot, caller)
  if (!chat) {
    return target
  }
  const toConversation =
    once &&
    runtime
      .getExternalConversationSeam()
      ?.conversationTurn(runtimeChatHost(runtime), chat.sessionId)
  return {
    ...target,
    runsIn: 'chat',
    chat: { sessionId: chat.id, homeIfGone: true, ...(toConversation ? { toConversation } : {}) }
  }
}
