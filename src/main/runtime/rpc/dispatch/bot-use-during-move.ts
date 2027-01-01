// A person who uses a bot that is on its way to another computer calls the move off, and the use runs once
// the bot surely stays. Here, as every command of the app, a phone and the CLI comes through here.
import type { Bot } from '#shared/bot-types'
import { botHome, botHomeAgent } from '#shared/bots/chats/bot-home-of'
import { isRecord } from '#shared/validation/record'
import type { RpcContext } from '../core'
import { usesNoBot } from './bot-use-commands'
import { botsNamed, type BotNames } from './bot-use-names'

type Caller = Pick<RpcContext, 'runtime' | 'callerScope'>

function isUse(method: string, params: unknown): boolean {
  const operation = method === 'agentSession.mcp' && isRecord(params) ? params.operation : null
  return !usesNoBot(method) && !(isRecord(operation) && operation.action === 'status')
}

/** An open window asks for the caller's Home Chat by itself. Where that chat is there as it should be, it
 *  only answers which one it is; else it makes one or writes to the bot. */
async function onlyShowsHome(context: Caller, method: string, bot: Bot): Promise<boolean> {
  if (method !== 'bots.chat.open') {
    return false
  }
  const [{ callerHomeOf }, { botShareScopeOf }, { getStructuredAgentSessionHost }] =
    await Promise.all([
      import('../methods/bots/chats/caller-home'),
      import('../../../bots/team-share/bot-share-chats'),
      import('../../../native-chat/agent-session-wire/host/structured-agent-session-registry')
    ])
  const of = callerHomeOf(botShareScopeOf(context))
  const home = botHome(bot, of)
  const saved = home && getStructuredAgentSessionHost()?.deps.store.getConversation(home)
  return Boolean(saved) && botHomeAgent(bot, of) !== undefined
}

async function callOffMoves(
  context: Caller,
  leaving: ReadonlySet<string>,
  method: string,
  params: unknown
): Promise<void> {
  const { records } = context.runtime.parts.bots
  // What can't be found now may be any of them: a move called off starts again.
  const named = await botsNamed(context.runtime, method, params).catch((): BotNames => [undefined])
  const isUnsure = named.length === 0 || named.includes(undefined)
  for (const bot of records.list().filter(({ id }) => leaving.has(id))) {
    if ((isUnsure || named.includes(bot.id)) && !(await onlyShowsHome(context, method, bot))) {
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
  const leaving = context.runtime.parts.bots.records.departures.leaving()
  return leaving.size ? callOffMoves(context, leaving, method, params) : undefined
}
