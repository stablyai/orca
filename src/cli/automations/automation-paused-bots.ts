import type { Automation } from '#shared/automations/automation-definition'
import { automationPausedBot } from '#shared/automations/automation-paused-bot'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { callBots } from '../bots/bot-client'
import type { HandlerContext } from '../dispatch/dispatch'

/** The name of the paused bot that stops each automation, by automation id. */
export type PausedBotNames = ReadonlyMap<string, string>

/** Asks the host only when a bot could stop one of them; a host that cannot answer names none. */
export async function readPausedBotNames(
  client: HandlerContext['client'],
  automations: readonly Automation[]
): Promise<PausedBotNames> {
  if (!automations.some((automation) => automation.enabled && automation.bot)) {
    return new Map()
  }
  const { bots } = await callBots(client, 'bots.list').then(
    ({ result }) => result,
    (): Pick<RpcResultByMethod['bots.list'], 'bots'> => ({ bots: [] })
  )
  const names = new Map<string, string>()
  for (const automation of automations) {
    const bot = automationPausedBot(automation, bots)
    if (bot) {
      names.set(automation.id, bot.name)
    }
  }
  return names
}
