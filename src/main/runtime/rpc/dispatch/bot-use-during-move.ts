// Whoever uses a bot that is on its way to another computer calls the move off, and the use runs once the
// bot surely stays. Here, as every command of the app, a phone and the CLI comes through here.
import type { Bot } from '#shared/bot-types'
import { botHome } from '#shared/bots/chats/bot-home-of'
import { isRecord } from '#shared/validation/record'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../core'
import { agentSessionActOf } from './keep-read-run'

/** What an open window sends without anybody using the bot: it leaves the bot as it is, or notes what
 *  somebody has read and how its picture looks. Any other method is a use, so a new
 *  one is until it is named here. */
const ONLY_READS = [
  /^automation\.(list|runs|show)$/,
  /^webhooks\.(call|calls|card|check|list)$/,
  /^bots\.(activity|agentChoices|asks|chatTree|connectors|deletePlan|list|resultPlaces|roster)$/,
  /^bots\.(access|composio|discord|github|lark|linear|links|plugin|slack|teams|telegram|work)\.(apps?|connections|events|eventsStatus|guilds|list|members|people|state|status|users)$/,
  /^bots\.avatar\.(read|slackIcon\.(upload|wanted))$/,
  /^bots\.chats(\.(own|search|seen|unseen))?$/,
  /^bots\.groups\.(list|read|turnRows)$/,
  /^bots\.items\.(chatOpenTarget|list|show|owner\.(list|mark|opened|show))$/,
  /^bots\.(memory\.history|request\.outcome|tidyUp\.get|upNext\.(seen|unseen))$/,
  /^bots\.(offer\.(lookup|reservation)|share\.(review|status|view))$/,
  /^bots\.(googleSetup\.read|plugin\.claimState|skillProjects\.scan)$/,
  /^bots\.tools\.(context|details|list|problems|signInStatus)$/
]

type Caller = Pick<RpcContext, 'runtime' | 'callerScope'>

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

/** Opening the caller's Home Chat makes one only where there is none yet. */
async function opensHomeThere(context: Caller, bot: Bot): Promise<boolean> {
  const { callerHomeOf } = await import('../methods/bots/chats/caller-home')
  const { botShareScopeOf } = await import('../../../bots/team-share/bot-share-chats')
  return botHome(bot, callerHomeOf(botShareScopeOf(context))) !== null
}

async function callOffMoves(
  { records }: OrcaRuntimeService['parts']['bots'],
  leaving: readonly string[],
  method: string,
  isOf: (bot: Bot) => Promise<boolean>
): Promise<void> {
  for (const botId of leaving) {
    const bot = records.list().find(({ id }) => id === botId)
    if (bot && (await isOf(bot))) {
      await records.departures.free(bot.id, method)
    }
  }
}

/** Nothing to wait for where no bot is being moved, so commands keep their order. */
export function callOffMoveOfUsedBot(
  context: Caller,
  method: string,
  params: unknown
): Promise<void> | undefined {
  if (!isUse(method, params)) {
    return undefined
  }
  const { runtime } = context
  const { bots } = runtime.parts
  const leaving = bots.records.departures.leaving()
  return leaving.length
    ? callOffMoves(
        bots,
        leaving,
        method,
        async (bot) =>
          (await names(runtime, bot, params)) &&
          !(method === 'bots.chat.open' && (await opensHomeThere(context, bot)))
      )
    : undefined
}
