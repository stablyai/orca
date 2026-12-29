import type { PlaceAskers } from '../../../../bots/runs/bot-result-place'
import { turnActsForOwner } from '../../../../bots/access/bot-request-asker'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import { actsForOwner } from '#shared/bots/access/bot-acts-for'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { isPersonRpcCaller } from '../../callers/rpc-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../../core'
import { botOfSession } from '../../../../bots/chats/bot-session-tabs'
import { callerBotChat } from '../bots/chats/chat-list'
import { readBotTurn } from '../orchestration/messaging/bot-recipient'

/** Whom the calling turn acts for when it names a channel, or another chat's thread, for results and that
 *  isn't the owner alone, so a place they may not see is refused; one Orca can't read is nobody it can name. */
export async function resultPlaceAskers(
  context: RpcContext,
  caller: string | undefined,
  target: AutomationBotTarget | undefined
): Promise<{ askers?: PlaceAskers }> {
  const sessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId ?? caller
  const resultsTo = target?.resultsTo
  const inChannel = typeof resultsTo === 'object' && 'channel' in resultsTo
  const chatId = resultsTo === 'thread' ? target?.chat?.sessionId : undefined
  if (!sessionId || isPersonRpcCaller(context) || !(inChannel || chatId)) {
    return {}
  }
  const { runtime } = context
  // Whoever asks in a thread is in it.
  if (chatId && (await isChatOf(runtime, sessionId, chatId))) {
    return {}
  }
  const askers = await askersOf(runtime, sessionId)
  if (chatId && askers) {
    throw new InvalidArgumentError(
      "Orca can't tell that whoever asks for this is in that chat's thread, so nothing was saved. The bot's owner can choose it."
    )
  }
  return askers ? { askers } : {}
}

async function askersOf(
  runtime: RpcContext['runtime'],
  sessionId: string
): Promise<PlaceAskers | undefined> {
  try {
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const { turn } = await readBotTurn(runtime, db, sessionId)
    const { carried = [] } = turn
    return turnActsForOwner(turn) && (carried.length === 0 || actsForOwner(carried))
      ? undefined
      : [...turn.askers, ...carried]
  } catch (error) {
    console.warn('[automations] could not read whom a result place is for', error)
    return [{ kind: 'unknown' }]
  }
}

async function isChatOf(
  runtime: RpcContext['runtime'],
  sessionId: string,
  chatId: string
): Promise<boolean> {
  const bot = botOfSession(runtime.parts.bots.records, sessionId)
  return bot !== null && (await callerBotChat(runtime, bot, sessionId))?.id === chatId
}
