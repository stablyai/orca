// Whoever uses a bot that is on its way to another computer calls the move off, and the use runs once the
// bot surely stays. Here, as every command of the app, a phone and the CLI comes through here.
import type { Bot } from '#shared/bot-types'
import { isRecord } from '#shared/validation/record'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { agentSessionActOf } from './keep-read-run'

/** What leaves the bot as it is, or only notes what somebody has read. Any other method is a use, so a new
 *  one is until it is named here. */
const ONLY_READS = [
  /^automation\.(list|runs|show)$/,
  /^webhooks\.(call|calls|card|check|list)$/,
  /^bots\.(activity|agentChoices|asks|chatTree|connectors|deletePlan|list|resultPlaces|roster)$/,
  /^bots\.(access|composio|discord|github|lark|linear|links|plugin|slack|teams|telegram|work)\.(apps?|connections|events|eventsStatus|guilds|list|members|people|state|status|users)$/,
  /^bots\.avatar\.(read|slackIcon\.wanted)$/,
  /^bots\.chats(\.(own|search|seen|unseen))?$/,
  /^bots\.groups\.(list|read|turnRows)$/,
  /^bots\.items\.(chatOpenTarget|list|show|owner\.(list|mark|opened|show))$/,
  /^bots\.(memory\.history|request\.outcome|tidyUp\.get|upNext\.(seen|unseen))$/,
  /^bots\.(offer\.(lookup|reservation)|share\.(review|status|view))$/,
  /^bots\.tools\.(context|details|list|problems|signInStatus)$/
]

function isUse(method: string, params: unknown): boolean {
  if (method.startsWith('agentSession.')) {
    return agentSessionActOf(method, params) !== null
  }
  return (
    /^(automation|bots|threads\.change|webhooks)\b/.test(method) &&
    !ONLY_READS.some((reads) => reads.test(method))
  )
}

function textsIn(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value]
  }
  return isRecord(value) ? Object.values(value).flatMap(textsIn) : []
}

/** Whether the call names the bot, its home, or a chat, automation, webhook or item of it. */
async function names(runtime: OrcaRuntimeService, bot: Bot, params: unknown): Promise<boolean> {
  const { botOfSession } = await import('../../../bots/chats/bot-session-tabs')
  const { webhookAgentOf } = await import('../methods/bots/composio/composio-ingress')
  const { bots, host } = runtime.parts
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  const automations = host.requireStore().listAutomations()
  const isIts = (text: string) =>
    text === bot.id ||
    text === bot.folderWorkspaceId ||
    text.endsWith(home) ||
    automations.some((its) => its.id === text && its.bot?.botId === bot.id) ||
    botOfSession(bots.records, text)?.id === bot.id ||
    webhookAgentOf(runtime, text) === bot.id
  if (textsIn(params).some(isIts)) {
    return true
  }
  const item = isRecord(params) && typeof params.item === 'string' ? params.item : null
  if (item === null) {
    return false
  }
  const { findItem } = await import('../methods/bots/items/write-support')
  return (await findItem(bots.botItems.store(false), item))?.ownerBotId === bot.id
}

export async function callOffMoveOfUsedBot(
  runtime: OrcaRuntimeService,
  method: string,
  params: unknown
): Promise<void> {
  const { records } = runtime.parts.bots
  const leaving = records.list().filter(({ id }) => records.departures.isLeaving(id))
  if (!leaving.length || !isUse(method, params)) {
    return
  }
  for (const bot of leaving) {
    if (await names(runtime, bot, params)) {
      await records.departures.free(bot.id)
    }
  }
}
