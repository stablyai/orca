import type { Automation } from '../../shared/automations/automation-definition'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { terminalSafeLine } from '../../shared/terminal/output/terminal-safe-text'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { callBots, findBot, type BotsListResult } from '../bots/bot'
import {
  formatAutomationList,
  printAutomationResult,
  type AutomationListPayload,
  type AutomationShowPayload
} from './automation-format'
import { withWontFire } from './automation-event-triggers-cli'

type Client = HandlerContext['client']

type AutomationRemoved = {
  removed: boolean
  id: string
  /** Added by the CLI from `automation.show`. */
  name?: string
  /** The owning bot; name is absent once the bot is deleted. */
  bot?: { botId: string; name?: string }
}

async function listAutomations(
  client: Client,
  botSelector: string | undefined
): Promise<RuntimeRpcSuccess<AutomationListPayload>> {
  const botId = botSelector ? (await findBot(client, botSelector)).id : undefined
  const listed = await client.call<AutomationListPayload>('automation.list')
  return botId ? { ...listed, result: automationsOfBot(listed.result, botId) } : listed
}

// Filtered here, not by the host: an older host strips an unknown botId and lists every bot's.
function automationsOfBot(listed: AutomationListPayload, botId: string): AutomationListPayload {
  const automations = listed.automations.filter((automation) => automation.bot?.botId === botId)
  const ids = new Set(automations.map(({ id }) => id))
  return {
    ...listed,
    automations,
    ...(listed.items ? { items: listed.items.filter((item) => ids.has(item.automationId)) } : {}),
    ...(listed.firedWaits ? { firedWaits: listed.firedWaits.filter((id) => ids.has(id)) } : {})
  }
}

/** The automation and, by name while it still exists, its bot. */
async function describeAutomation(
  client: Client,
  automation: Automation
): Promise<Pick<AutomationRemoved, 'name' | 'bot'>> {
  const botId = automation.bot?.botId
  if (!botId) {
    return { name: automation.name }
  }
  const botName = await callBots<BotsListResult>(client, 'bots.list').then(
    ({ result }) => result.bots.find((bot) => bot.id === botId)?.name,
    () => undefined
  )
  return { name: automation.name, bot: botName ? { botId, name: botName } : { botId } }
}

function formatAutomationRemoved(result: AutomationRemoved): string {
  const name = result.name ? ` "${terminalSafeLine(result.name)}"` : ''
  const bot = result.bot ? ` (bot ${terminalSafeLine(result.bot.name ?? result.bot.botId)})` : ''
  const automation = `${result.id}${name}${bot}`
  return result.removed
    ? `Removed automation ${automation}.`
    : `Automation ${automation} not removed.`
}

export const AUTOMATION_LIST_REMOVE_HANDLERS: Record<string, CommandHandler> = {
  'automations list': async ({ flags, client, json }) => {
    const listed = await listAutomations(client, getPresentStringFlag(flags, 'bot'))
    printAutomationResult(await withWontFire(client, listed), json, formatAutomationList)
  },
  'automations remove': async ({ flags, client, json }) => {
    const id = getRequiredStringFlag(flags, 'id')
    // The owner fences the delete; older hosts omit it and impose no precondition.
    const shown = await client.call<AutomationShowPayload>('automation.show', { id })
    const { automation, owner: expectedOwner } = shown.result
    const described = await describeAutomation(client, automation)
    const result = await client.call<AutomationRemoved>('automation.delete', {
      id,
      ...(expectedOwner ? { expectedOwner } : {})
    })
    printResult(
      { ...result, result: { ...result.result, ...described } },
      json,
      formatAutomationRemoved
    )
  }
}
