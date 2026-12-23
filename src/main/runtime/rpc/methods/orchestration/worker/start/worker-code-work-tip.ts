// Once per bot, its first worker start for its owner says the owner can ask it to do code work itself.
import { BotItemError } from '../../../../../../bots/bot-item-error'
import { turnActsForOwner } from '../../../../../../bots/bot-request-asker'
import { sessionCallerOf } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import type { RpcContext } from '../../../../core'
import { itemsWriter } from '../../../bots-items-caller'
import { readBotTurn } from '../../messaging/bot-turn-read'
import { withCodeWorkTipNext } from '../../receipt-next'

type TipContext = Pick<RpcContext, 'runtime' | 'orchestrationCaller'>

/** Call before the start, whose own work record would read as an earlier one. */
export async function prepareCodeWorkTip(ctx: TipContext): Promise<(receipt: unknown) => unknown> {
  const claim = await prepareClaim(ctx).catch(warnTip)
  return (receipt) => (claim ? withCodeWorkTipNext(receipt, () => claim().catch(warnTip)) : receipt)
}

async function prepareClaim({
  runtime,
  orchestrationCaller
}: TipContext): Promise<(() => Promise<boolean>) | false> {
  const sessionId = sessionCallerOf(orchestrationCaller)?.sessionId
  const bot = sessionId ? ownChatBot(runtime, sessionId) : null
  if (!bot || !sessionId || bot.codeWorkTip === 'shown') {
    return false
  }
  if (!bot.codeWorkTip) {
    const codeWorkTip = (await runtime.botWork.hasStarted(bot.id)) ? 'shown' : 'due'
    await runtime.bots.update(bot.id, (saved) => (saved.codeWorkTip ? null : { codeWorkTip }))
    if (codeWorkTip === 'shown') {
      return false
    }
  }
  const { turn } = await readBotTurn(runtime, runtime.getOrchestrationDb(), sessionId)
  // The owner may never read an automation's run.
  if (turn.automationRun || !turnActsForOwner(turn)) {
    return false
  }
  return async () => {
    let claimed = false
    await runtime.bots.update(bot.id, (saved) => {
      claimed = saved.codeWorkTip === 'due'
      return claimed ? { codeWorkTip: 'shown' } : null
    })
    return claimed
  }
}

/** Null for a worker, a background run and anyone's own agent. */
function ownChatBot(runtime: TipContext['runtime'], sessionId: string) {
  try {
    return itemsWriter(sessionId, { runtime, pairedDeviceId: undefined }).bot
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
