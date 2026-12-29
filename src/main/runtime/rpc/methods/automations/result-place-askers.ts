import type { PlaceAskers } from '../../../../bots/runs/bot-result-place'
import { turnActsForOwner } from '../../../../bots/access/bot-request-asker'
import { requestAskersOf } from '../../../../bots/access/bot-request-askers-of'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import { actsForOwner } from '#shared/bots/access/bot-acts-for'
import { isPersonRpcCaller } from '../../callers/rpc-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../../core'
import { callerBotChat } from '../bots/chats/chat-list'
import type { ActingSender } from '../orchestration/messaging/bot-recipient'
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
  if (isPersonRpcCaller(context) || !(inChannel || chatId)) {
    return {}
  }
  const acting = await actingIn(context, caller)
  const carried = acting?.turn.carried ?? []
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

/** What an edit saves; one that keeps the chat and its results keeps the thread, which no client can name. */
export function editedTarget(
  next: AutomationBotTarget | undefined,
  saved: AutomationBotTarget | undefined
): AutomationBotTarget | undefined {
  return next &&
    saved?.chat?.sessionId === next.chat?.sessionId &&
    saved?.resultsTo === next.resultsTo
    ? saved
    : (next ?? saved)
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
  const { terminalHandle, paneKey } = context.orchestrationCompatibilityEvidence ?? {}
  const terminal = { address: terminalHandle ?? '', paneKey: paneKey ?? null }
  try {
    return await callerActsIn(context.runtime, context.orchestrationCaller, terminal, caller)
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
