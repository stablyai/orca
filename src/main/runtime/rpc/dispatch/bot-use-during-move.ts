// A person who uses a bot that is on its way to another computer calls the move off, and the use runs once
// the bot surely stays. Here, as every command of the app, a phone and the CLI comes through here.
import type { Bot } from '#shared/bot-types'
import { botHome } from '#shared/bots/chats/bot-home-of'
import { isRecord } from '#shared/validation/record'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../core'

const ABOUT_BOTS = /^(agentSession|automation|bots|google\.bot|threads\.change|webhooks)\b/

/** What an open window sends without anybody using the bot: it leaves the bot as it is, or notes what
 *  somebody has read, how its picture looks or how a sign-in goes on. Any other command is a use, so a new
 *  one is until it is named here. */
const ONLY_READS = [
  /^agentSession\.(accountUsage|acknowledgeAttention|adoptCodexThreadNames|agents|backgroundCommand)$/,
  /^agentSession\.(commands|continuationContext|conversationOutline|createSupport|currentRequests)$/,
  /^agentSession\.(earlierOperations|ensure|find|handoffStatus|history|hold|item|liveTextShown)$/,
  /^agentSession\.(mcpAppDocument|mcpAppReadResource|modelCatalog|options|readVisual|readVisualImage)$/,
  /^agentSession\.(release|restartLaunchSettled|restartResumable|reveal|rewindCheckpoint|signInEnv)$/,
  /^agentSession\.(subscribe\w*|toolCaller|unsubscribe|workflowAgentTranscript)$/,
  /^automation\.(list|runs|show)$/,
  /^webhooks\.(call|calls|card|check|list)$/,
  /^bots\.(activity|agentChoices|asks|chatTree|connectors|deletePlan|list|resultPlaces|roster)$/,
  /^bots\.(access|composio|discord|github|lark|linear|links|plugin|slack|teams|telegram|work)\.(apps?|connections|eventsStatus|guilds|list|members|people|state|status|users)$/,
  /^bots\.avatar\.(read|slackIcon\.(upload|wanted))$/,
  /^bots\.chats(\.(own|search|seen|unseen))?$/,
  /^bots\.groups\.(list|read|turnRows)$/,
  /^bots\.items\.(chatOpenTarget|list|show|owner\.(list|mark|opened|show))$/,
  /^bots\.(memory\.history|request\.outcome|tidyUp\.get|upNext\.(seen|unseen))$/,
  /^bots\.(offer\.reservation|share\.(review|status|view))$/,
  /^bots\.(googleSetup\.read|import\.sources|skillProjects\.scan|teams\.offered)$/,
  /^bots\.(connect\.wait|lark\.(hearsApps|pollQr)|plugin\.claimState|teams\.wait)$/,
  /^bots\.telegram\.(claimState|pollPairing)$/,
  /^bots\.tools\.(context|details|list|problems|signIn\.wait|signInStatus)$/
]

type Caller = Pick<RpcContext, 'runtime' | 'callerScope'>

function isUse(method: string, params: unknown): boolean {
  if (ONLY_READS.some((reads) => reads.test(method))) {
    return false
  }
  const operation = method === 'agentSession.mcp' && isRecord(params) ? params.operation : null
  return !(isRecord(operation) && operation.action === 'status')
}

/** The bot whose chat, automation, webhook or item a command names, null for what is no bot's, and
 *  undefined where it doesn't say. */
async function botNamed(
  runtime: OrcaRuntimeService,
  method: string,
  params: unknown
): Promise<string | null | undefined> {
  const { bots, host } = runtime.parts
  const given = isRecord(params) ? params : {}
  const text = (key: string, of: Record<string, unknown> = given) => {
    const value = of[key]
    return typeof value === 'string' ? value : undefined
  }
  const [bot, envelope] = [given.bot, given.envelope].map((each) => (isRecord(each) ? each : {}))
  const botId = text('botId') ?? text('botId', bot)
  if (botId) {
    return botId
  }
  const workspace = text('worktree') ?? text('workspaceId')
  if (workspace) {
    const isHome = (each: Bot) =>
      workspace === each.folderWorkspaceId ||
      workspace.endsWith(folderWorkspaceKey(each.folderWorkspaceId))
    return bots.records.list().find(isHome)?.id ?? null
  }
  const chat = text('sessionId', envelope) ?? text('sessionId')
  if (chat) {
    const { botOfSession } = await import('../../../bots/chats/bot-session-tabs')
    return botOfSession(bots.records, chat)?.id ?? null
  }
  if (method.startsWith('automation.')) {
    const automations = host.requireStore().listAutomations()
    return automations.find(({ id }) => id === given.id)?.bot?.botId ?? null
  }
  const hook = text('hookId')
  if (hook) {
    const { webhookAgentOf } = await import('../methods/bots/composio/composio-ingress')
    return webhookAgentOf(runtime, hook)
  }
  const [item, items] = [text('item'), await bots.botItems.existingStore(false)]
  if (item && items) {
    const { findItem } = await import('../methods/bots/items/write-support')
    return (await findItem(items, item))?.ownerBotId ?? null
  }
  // A member's seat in a group stays here.
  return text('groupId') ? null : undefined
}

/** Opening the caller's Home Chat makes one only where there is none yet. */
async function onlyShowsHome(context: Caller, method: string, bot: Bot): Promise<boolean> {
  if (method !== 'bots.chat.open') {
    return false
  }
  const { callerHomeOf } = await import('../methods/bots/chats/caller-home')
  const { botShareScopeOf } = await import('../../../bots/team-share/bot-share-chats')
  return botHome(bot, callerHomeOf(botShareScopeOf(context))) !== null
}

async function callOffMoves(
  context: Caller,
  leaving: ReadonlySet<string>,
  method: string,
  params: unknown
): Promise<void> {
  const { records } = context.runtime.parts.bots
  // What can't be read now may be any of them: a move called off starts again.
  const named = await botNamed(context.runtime, method, params).catch(() => undefined)
  for (const bot of records.list().filter(({ id }) => leaving.has(id))) {
    if ((named === undefined || named === bot.id) && !(await onlyShowsHome(context, method, bot))) {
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
  if (!ABOUT_BOTS.test(method)) {
    return undefined
  }
  const leaving = context.runtime.parts.bots.records.departures.leaving()
  return leaving.size && isUse(method, params)
    ? callOffMoves(context, leaving, method, params)
    : undefined
}
