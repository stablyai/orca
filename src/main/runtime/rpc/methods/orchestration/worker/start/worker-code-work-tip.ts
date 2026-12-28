// Once per bot, its first worker start for its owner in a direct chat says they can ask it to do code
// work itself.
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { BotItemError } from '../../../../../../bots/items/bot-item-error'
import { botOfSession } from '../../../../../../bots/chats/bot-session-tabs'
import { sessionCallerOf } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import type { RpcContext } from '../../../../core'
import { itemsWriter, type BotItemWriter } from '../../../bots/items/items-caller'
import { readBotTurn } from '../../messaging/bot-turn-read'
import { withCodeWorkTipNext } from '../../receipt-next'

type TipContext = Pick<RpcContext, 'runtime' | 'orchestrationCaller'>

/** Call before the start, whose own work record would read as an earlier one. */
export async function prepareCodeWorkTip(ctx: TipContext): Promise<(receipt: unknown) => unknown> {
  const claim = await prepareClaim(ctx).catch(warnTip)
  return (receipt) =>
    claim ? withCodeWorkTipNext(receipt, claim.tip, () => claim.take().catch(warnTip)) : receipt
}

async function prepareClaim({
  runtime,
  orchestrationCaller
}: TipContext): Promise<{ tip: string; take: () => Promise<boolean> } | false> {
  const sessionId = sessionCallerOf(orchestrationCaller)?.sessionId
  // First, as `ownChat` reads the database and most starts come after the tip.
  if (!sessionId || botOfSession(runtime.bots, sessionId)?.codeWorkTip === 'shown') {
    return false
  }
  const chat = ownChat(runtime, sessionId)
  const bot = chat?.bot
  if (!bot) {
    return false
  }
  // None while the bot does the work itself; it stays due for a later change back.
  const tip = botWorkChoiceTexts(runtime.bots.workChoices(bot)).codeWork.firstWorkerTip
  if (tip === null) {
    return false
  }
  if (!bot.codeWorkTip) {
    const codeWorkTip = (await runtime.botWork.hasStarted(bot.id)) ? 'shown' : 'due'
    await runtime.bots.update(bot.id, (saved) => (saved.codeWorkTip ? null : { codeWorkTip }))
    if (codeWorkTip === 'shown') {
      return false
    }
  }
  if (!(await answersOwnerDirectly(runtime, chat))) {
    return false
  }
  const take = async () => {
    let claimed = false
    await runtime.bots.update(bot.id, (saved) => {
      claimed = saved.codeWorkTip === 'due'
      return claimed ? { codeWorkTip: 'shown' } : null
    })
    return claimed
  }
  return { tip, take }
}

/** Whether the owner asked the running turn in their own chat in Orca or a direct message,
 *  whoever else may read it. Each check names what is allowed, so a place Orca can't tell is not. */
async function answersOwnerDirectly(
  runtime: TipContext['runtime'],
  { sessionId, actor }: BotItemWriter
): Promise<boolean> {
  if ([sessionId, actor.chatId].some(isBotGroupMemberSession)) {
    return false
  }
  const { turn, triggeredBy } = await readBotTurn(runtime, runtime.getOrchestrationDb(), sessionId)
  // No person's message opened the running turn: a chat app may never get its answer.
  if (turn.rootItemId === null || turn.readBack) {
    return false
  }
  if (turn.automationRun || triggeredBy || turn.requestIds.length > 0) {
    return false
  }
  if (turn.typedByAnother || turn.sentByAgentCli) {
    return false
  }
  const inDirectMessage = turn.askers.some((asker) => asker.kind === 'person')
  const link = runtime.getExternalConversationSeam()?.linkForSession(sessionId)
  return (
    turn.askers.length > 0 &&
    turn.askers.every(
      (asker) =>
        asker.kind === 'owner' ||
        (asker.kind === 'person' && asker.role === 'owner' && asker.placeKind === 'direct_message')
    ) &&
    // What the owner types into a thread's chat can post to that thread.
    (!link || link.bot?.kind === 'bot-chat' || inDirectMessage)
  )
}

/** Null for a worker, a background run and anyone's own agent. */
function ownChat(runtime: TipContext['runtime'], sessionId: string) {
  try {
    return itemsWriter(sessionId, { runtime, pairedDeviceId: undefined })
  } catch (error) {
    if (error instanceof BotItemError) {
      return null
    }
    throw error
  }
}

function warnTip(error: unknown): false {
  console.warn('[bots] the code work tip failed', error)
  return false
}
