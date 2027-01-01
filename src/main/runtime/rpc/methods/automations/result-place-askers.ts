import type { PlaceAskers } from '../../../../bots/runs/bot-result-place'
import { turnActsForOwner } from '../../../../bots/access/bot-request-asker'
import { requestAskersOf } from '../../../../bots/access/bot-request-askers-of'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import { actsForOwner } from '#shared/bots/access/bot-acts-for'
import { isPersonRpcCaller } from '../../callers/rpc-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../../core'
import { readBotWriteTurn } from '../bots/access/write-turn'
import { callerBotChat } from '../bots/chats/chat-list'
import type { ActingSender } from '../orchestration/messaging/bot-recipient'
import { keepsThread } from '../../../integrations/automations/runtime-automation-target'
import { isAnother } from '../../../../bots/turns/bot-read-for'
import { teammateAsking, whoAsks } from './runs-in-caller-chat'
import { callerActsIn } from '../orchestration/messaging/peer-mail-sending-askers'

/** Whom the calling turn acts for when it names a channel, or a chat's thread, for results and that isn't
 *  the owner alone, so a place they may not see is refused; one Orca can't read is nobody it can name. */
export async function resultPlaceAskers(
  context: RpcContext,
  caller: string | undefined,
  target: AutomationBotTarget | undefined
): Promise<{ askers?: PlaceAskers }> {
  const resultsTo = target?.resultsTo
  const inChannel = typeof resultsTo === 'object' && 'channel' in resultsTo
  const chatId = target && threadChatOf(target)
  const teammate = teammateAsking(context)
  if ((!teammate && isPersonRpcCaller(context)) || !(inChannel || chatId)) {
    return {}
  }
  if (teammate && !chatId) {
    return { askers: [teammate] }
  }
  const acting = await actingIn(context, caller)
  const whom = await whoAsks(context, caller, target?.botId)
  // An automation's run posts as the owner, though it works for whoever had it made.
  const worksFor = whom && isAnother(whom) ? [whom] : []
  const carried = [...(acting?.turn.carried ?? []), ...worksFor]
  if (acting && turnActsForOwner(acting.turn) && (carried.length === 0 || actsForOwner(carried))) {
    return {}
  }
  const all = acting
    ? [...requestAskersOf(acting.turn), ...carried]
    : [{ kind: 'unknown' as const }]
  if (chatId && !(acting && (await askedInThread(context, acting, all, chatId)))) {
    throw new InvalidArgumentError(
      "Orca can't tell that whoever asks for this is in that chat's thread, so nothing was saved. The bot's owner can choose it."
    )
  }
  return inChannel ? { askers: all } : {}
}

/** The place an edit's results go to, for the check: a thread it keeps, a wait's too, is as if chosen now,
 *  as no client can name it. */
export function editedTarget(
  next: AutomationBotTarget | undefined,
  saved: AutomationBotTarget | undefined
): AutomationBotTarget | undefined {
  const target = next ?? saved
  if (!target || !saved?.chat || saved.chat.sessionId !== target.chat?.sessionId) {
    return target
  }
  const { sessionId } = saved.chat
  const toConversation = keepsThread(saved, target) ? (true as const) : undefined
  return { ...target, chat: { sessionId, toConversation } }
}

/** The chat whose thread a person chose for results; a wait made in a thread chose nothing. */
function threadChatOf({ resultsTo, chat }: AutomationBotTarget): string | undefined {
  return resultsTo === 'thread' || (chat?.toConversation && !chat.homeIfGone)
    ? chat?.sessionId
    : undefined
}

async function actingIn(
  context: RpcContext,
  caller: string | undefined
): Promise<ActingSender | null> {
  const { runtime } = context
  const { terminalHandle, paneKey } = context.orchestrationCompatibilityEvidence ?? {}
  const terminal = { address: terminalHandle ?? '', paneKey: paneKey ?? null }
  try {
    const acting = await callerActsIn(runtime, context.orchestrationCaller, terminal, caller)
    if (!acting?.worker || !acting.sessionId) {
      return acting
    }
    // A worker asks for whom its chat works for now, as a call from that chat does.
    const now = await readBotWriteTurn(runtime, acting.sessionId, undefined)
    return now && { ...acting, turn: now.turn }
  } catch (error) {
    console.warn('[automations] could not read whom a result place is for', error)
    return null
  }
}

/** Whether they all asked in the thread that chat answers, not through another chat's request. */
async function askedInThread(
  { runtime }: RpcContext,
  { bot, sessionId, turn, conversation }: ActingSender,
  askers: PlaceAskers,
  chatId: string
): Promise<boolean> {
  return (
    bot !== null &&
    sessionId !== null &&
    turn.requestIds.length === 0 &&
    askers.every(
      (asker) =>
        asker.kind === 'owner' || (asker.kind === 'person' && asker.source === conversation?.source)
    ) &&
    (await callerBotChat(runtime, bot, sessionId))?.id === chatId
  )
}
