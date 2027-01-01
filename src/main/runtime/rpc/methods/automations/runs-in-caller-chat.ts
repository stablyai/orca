import type {
  Automation,
  AutomationBotTarget,
  AutomationUpdateInput
} from '#shared/automations/automation-definition'
import { botOfSession } from '../../../../bots/chats/bot-session-tabs'
import { botGroupRoomChat } from '../../../../bots/groups/bot-group-automation-run'
import { runtimeBotGroups } from '../../../../bots/groups/bot-group-runtime'
import { botGroupRoomSeatOfTarget, isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { runtimeChatHost } from '../../../../external-conversations/external-conversation-chat'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { InvalidArgumentError, type RpcContext } from '../../core'
import { isAgentRpcCaller, isPersonRpcCaller } from '../../callers/rpc-caller-identity'
import type { BotRequestAsker, BotRequestPerson } from '#shared/bots/access/bot-acts-for'
import { isAnother, whomByAccess, whomCallerWorksFor } from '../../../../bots/turns/bot-read-for'
import {
  actingTeammateOf,
  botShareAsker,
  botShareScopeOf
} from '../../../../bots/team-share/bot-share-chats'
import { openerOf, runningTurnOf } from '../../../../bots/turns/bot-turn-for'
import { isTheirs } from '../../../../bots/team-share/teammate-automations'
import { fromOwnersTerminal } from '../bots/access/owner-turn'
import { memberInTurn } from '../bots/access/member-turn'
import { callerBotChat } from '../bots/chats/chat-list'
import { botHomeOfChat } from '../../../../bots/access/bot-conversation-acts-for'

const GROUP_ROOM_SEAT_AUTOMATION_REFUSAL =
  "Only the human owner or that seat's own bot can schedule or edit an automation that runs in a group room seat. Do it in the Orca app as the human owner, or from that bot's own chats."

/** Group room runs post as the owner, so only the human owner or that seat's own bot may schedule or
 *  edit them, and not in a turn a team Member has a part in. */
export async function assertBotGroupRoomAutomationCaller(
  target: AutomationBotTarget | undefined,
  caller: string | undefined,
  context: Pick<RpcContext, 'caller' | 'callerScope' | 'runtime'>
): Promise<void> {
  const seat = botGroupRoomSeatOfTarget(target)
  if (!target || !seat) {
    return
  }
  if (
    context.caller !== undefined &&
    !isAgentRpcCaller(context.caller) &&
    context.callerScope?.kind !== 'bot-share'
  ) {
    return
  }
  if (
    context.caller?.kind === 'local-cli' &&
    caller !== undefined &&
    isSeatBotChat(context.runtime, target.botId, seat, caller) &&
    !(await memberInTurn(context.runtime, caller, target.botId))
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
  const bot = isBotGroupMemberSession(caller)
    ? null
    : botOfSession(runtime.parts.bots.records, caller)
  return bot?.id === botId && botHomeOfChat(runtime, bot, caller) === 'owner'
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
  if (!caller || bot?.id !== target.botId) {
    return target
  }
  const home = (await memberInTurn(runtime, caller, bot.id)) ?? botHomeOfChat(runtime, bot, caller)
  return home === 'owner' ? target : { ...target, home: home.accountId }
}

/** Only the human owner in their own Orca window or paired device (never an agent, CLI, plugin, or teammate)
 *  may authorize a bot automation permission override above the bot's own ceiling. */
export function isOwnerDirectAutomationCaller(
  context: Pick<
    RpcContext,
    'caller' | 'callerScope' | 'plugin' | 'orchestrationCompatibilityEvidence'
  >,
  caller: string | undefined
): boolean {
  return (
    isPersonRpcCaller(context) &&
    !botShareScopeOf(context) &&
    caller === undefined &&
    !context.orchestrationCompatibilityEvidence?.agentSessionId
  )
}

/** A person's window or device, which someone who may only ask doesn't have, or the owner's shell with no
 *  agent in it. */
const editsAsOwner = async (context: RpcContext): Promise<boolean> =>
  isPersonRpcCaller(context) ||
  (!context.orchestrationCompatibilityEvidence?.agentSessionId && fromOwnersTerminal(context))

const NO_CHECK =
  'Only the owner, or somebody with full access, can add a check command. I can make the automation without one.'

function refuseIf(refused: unknown, why: string): void {
  if (refused) {
    throw new InvalidArgumentError(why)
  }
}

/** The teammate whose own app makes this call, as their messages in chat name them. */
export function teammateAsking(context: RpcContext): BotRequestPerson | null {
  const scope = actingTeammateOf(context)
  if (!scope) {
    return null
  }
  const bots = context.runtime.parts.bots.records.list()
  return botShareAsker(bots.find((bot) => bot.id === scope.botId) ?? {}, scope)
}

/** `whomCallerWorksFor`, refused when it can't be read. A teammate's app asks as they do in chat; the
 *  owner's own window or device is no turn's. */
export async function whoAsks(
  context: RpcContext,
  sessionId: string | undefined,
  botId: string | undefined
): Promise<BotRequestAsker | undefined> {
  const teammate = teammateAsking(context)
  if (teammate && botId) {
    return whomByAccess(context.runtime, botId, [teammate])
  }
  if (isPersonRpcCaller(context) || context.pairedDeviceId !== undefined) {
    return undefined
  }
  const { runtime, orchestrationCompatibilityEvidence: terminal } = context
  return whomCallerWorksFor(runtime, sessionId, terminal, botId).catch((error) => {
    console.warn('[automations] could not read who asks for an automation', error)
    throw new InvalidArgumentError(
      'Orca couldn’t read who asks for this, so it changed nothing. Run the same command again.'
    )
  })
}

/** A check command runs on this computer, so an automation of no bot takes one only from whoever may add one. */
export async function refuseCheckFromAnother(
  context: RpcContext,
  caller: string | undefined
): Promise<void> {
  const whom = await whoAsks(context, caller, undefined)
  refuseIf(whom && isAnother(whom), NO_CHECK)
}

/** An automation someone who may only ask has made keeps them; a teammate's (`home`) already is theirs. */
export async function withWhomItIsFor(
  context: RpcContext,
  caller: string | undefined,
  target: AutomationBotTarget,
  precheck?: AutomationUpdateInput['precheck']
): Promise<AutomationBotTarget> {
  const whom = await whoAsks(context, caller, target.botId)
  if (!whom || !isAnother(whom)) {
    return target
  }
  refuseIf(precheck, NO_CHECK)
  // When others wrote in the turn too, a teammate's own says so: it brings nobody's permission.
  return target.home && whom.kind === 'person' && !whom.relayed
    ? target
    : { ...target, isFor: whom }
}

/** Who asks to change what an automation does, or to delete it: refused for someone who may only ask,
 *  unless it is theirs. */
export async function whoChanges(
  context: RpcContext,
  caller: string | undefined,
  bot: AutomationBotTarget | undefined,
  what = 'change this automation. I can make one of your own.'
): Promise<BotRequestAsker | undefined> {
  const whom = await whoAsks(context, caller, bot?.botId)
  const theirs = whom?.kind === 'person' && bot && isTheirs(bot, whom)
  const others = whom && isAnother(whom) && !theirs
  refuseIf(others, `Only the owner, or somebody with full access, can ${what}`)
  return whom
}

/** What an edit may change of anybody's automation: whether and when it runs, and its name. */
const TIME_AND_NAME =
  /^(enabled|name|rrule|dtstart|timezone(Explicit)?|missedRunGraceMinutes|once)$/

/** Whether whoever asks for a change is the person the automation is for already. */
async function asksForTheirOwn(
  context: RpcContext,
  caller: string | undefined,
  bot: AutomationBotTarget
): Promise<boolean> {
  const teammate = teammateAsking(context)
  const inChat = !teammate && caller && botOfSession(context.runtime.parts.bots.records, caller)
  const asked = teammate
    ? [teammate]
    : inChat
      ? openerOf(await runningTurnOf(context.runtime, caller))
      : []
  return asked.length > 0 && asked.every((one) => one.kind === 'person' && isTheirs(bot, one))
}

/** What an edit sends along, refused as `whoChanges` says. New instructions from the owner, or from
 *  another with full access, make an automation the owner's. */
export async function editedFor(
  context: RpcContext,
  caller: string | undefined,
  { bot, prompt }: Partial<Pick<Automation, 'bot' | 'prompt'>>,
  updates: AutomationUpdateInput
): Promise<Pick<AutomationUpdateInput, 'bot'>> {
  const changes = Object.entries(updates).some(
    ([field, value]) => value !== undefined && !TIME_AND_NAME.test(field)
  )
  if (!changes) {
    return {}
  }
  const whom = await whoChanges(context, caller, bot)
  const moved = updates.bot && updates.bot.botId !== bot?.botId
  const there = moved
    ? await whoChanges(context, caller, { ...updates.bot!, home: bot?.home, isFor: bot?.isFor })
    : whom
  const rewritten = updates.prompt !== undefined && updates.prompt !== prompt
  if ([whom, there].some((one) => one && isAnother(one))) {
    refuseIf(updates.precheck, NO_CHECK)
    // A change others had a part in marks it so; its person's own new instructions take the mark away.
    const marked = bot?.isFor?.kind === 'person' && bot.isFor.relayed
    const person = [there, whom].find((one) => one?.kind === 'person')
    const marks = person && bot && (person.relayed || (rewritten && marked))
    return marks ? { bot: { ...(updates.bot ?? bot), isFor: person } } : {}
  }
  if (!bot?.isFor || !rewritten) {
    return {}
  }
  if (bot.isFor.kind === 'person' && (await asksForTheirOwn(context, caller, bot))) {
    const { relayed: _others, ...person } = bot.isFor
    return { bot: { ...(updates.bot ?? bot), isFor: person } }
  }
  const target: AutomationBotTarget = { ...(updates.bot ?? bot), isFor: { kind: 'owner' } }
  return whom?.kind === 'owner' || (!caller && (await editsAsOwner(context))) ? { bot: target } : {}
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
