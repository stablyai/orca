// A bot's MEMORY.md as Settings and the bot's own commands change it: every change goes through the
// host's memory record, so it lands in history and no turn end undoes it.
import {
  botMemoryChange,
  botMemoryDate,
  editBotMemoryFact,
  parseBotMemoryFacts
} from '../../../../../../shared/bot-memory-lines'
import { botMemoryLineFact } from '../../../../../../shared/bot-memory-line-fact'
import { quickAddBotMemoryChange } from '../../../../../../shared/bot-memory-quick-add'
import {
  BotChat,
  BotMemoryEdit,
  BotMemoryForget,
  BotMemoryUndo
} from '../../../../../../shared/rpc-contract/bots-params'
import type {
  BotMemoryAuthor,
  BotMemoryHistoryRow,
  BotMemoryHistoryView
} from '../../../../../../shared/bots/soul-memory/bot-memory-history'
import { actingTeammateOf, botShareAsker } from '../../../../../bots/team-share/bot-share-chats'
import { botHomeFolder } from '../../../../../bots/workspaces/bot-home'
import { namedOrCallerBot } from '../access/caller-bot'
import { readBotChats } from '../chats/chat-list'
import { isAgentRpcCaller } from '../../../callers/rpc-caller-identity'
import { FULL_ACCESS_SCOPED } from '../../../callers/rpc-method-callers'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import type { Bot } from '#shared/bot-types'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

// Older clients keep a date before U+FF1A in a fact's words, both as sent and as edited.
const DATE_IN_WORDS = /^\d{4}-\d{2}-\d{2}\uFF1A/

// Requests waiting on one history read share one view: a stalled disk holds no work per request.
const historyViews = new WeakMap<
  Promise<readonly BotMemoryHistoryRow[]>,
  Promise<BotMemoryHistoryView[]>
>()

async function historyView(
  runtime: Parameters<typeof readBotChats>[0],
  bot: Parameters<typeof readBotChats>[1],
  listed: Promise<readonly BotMemoryHistoryRow[]>
): Promise<BotMemoryHistoryView[]> {
  const rows = await listed
  // Chats that can't be read cost the history only their titles.
  const chats = await readBotChats(runtime, bot, null, true, 'sessions').catch(() => [])
  const titles = new Map(chats.map((chat) => [chat.id, chat.title]))
  return rows.map((row) => ({
    ...row,
    chat: 'sessionId' in row.by ? (titles.get(row.by.sessionId) ?? null) : null
  }))
}

/** Who asked for a change that names no chat: the owner or a teammate in Settings, or an `orca` command. */
function unnamedAuthor(context: RpcContext, bot: Bot): BotMemoryAuthor {
  const teammate = actingTeammateOf(context)
  if (teammate) {
    return { kind: 'owner', name: botShareAsker(bot, teammate).name }
  }
  return isAgentRpcCaller(context.caller) ? { kind: 'owner', via: 'cli' } : { kind: 'owner' }
}

export const BOT_MEMORY_METHODS = [
  defineMethod({
    // The one way a fact leaves a bot's MEMORY.md: a turn end puts back any other removal.
    name: 'bots.memory.forget',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: FULL_ACCESS_SCOPED },
    memberRefusalHint:
      "Ask for it with `orca bot change memory --old '<its line>' --title '<2 to 4 words>' --why '<who wants it and what for>'`.",
    params: BotMemoryForget,
    handler: async (params, context) => {
      context.runtime.parts.bots.records.assertEnabled()
      const { bot, caller } = namedOrCallerBot(params, context)
      return {
        forgot: await context.runtime.parts.bots.records.memory.forget(
          bot.id,
          botHomeFolder(bot),
          params.fact,
          caller ? { kind: 'bot', sessionId: caller } : unnamedAuthor(context, bot)
        )
      }
    }
  }),
  defineMethod({
    name: 'bots.memory.edit',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: FULL_ACCESS_SCOPED },
    params: BotMemoryEdit,
    handler: async (params, context) => {
      context.runtime.parts.bots.records.assertEnabled()
      const { bot } = namedOrCallerBot(params, context)
      if (params.fact === undefined && params.text.trim() === '') {
        throw new InvalidArgumentError('Missing text')
      }
      // A Quick add the file already states changes nothing and leaves nothing to undo.
      let stated = false
      await context.runtime.parts.bots.records.memory.change(
        bot.id,
        botHomeFolder(bot),
        unnamedAuthor(context, bot),
        (file) => {
          if (params.fact === undefined) {
            const asked = quickAddBotMemoryChange(file, params.text, botMemoryDate(new Date()))
            stated = asked.stated
            return asked.change
          }
          const facts = parseBotMemoryFacts(file)
          let fact = facts.find((entry) => entry.text === params.fact)
          if (!fact && DATE_IN_WORDS.test(params.fact)) {
            const sent = params.fact
            const asked = botMemoryLineFact(sent)
            const lines = file.split('\n')
            const dated = facts.find(
              (entry) =>
                entry.text === asked.text &&
                entry.date === asked.date &&
                lines[entry.line].includes(sent)
            )
            fact = dated && { ...dated, date: null }
          }
          if (!fact) {
            throw new InvalidArgumentError(
              'That memory changed meanwhile. Open it again to edit it.'
            )
          }
          return botMemoryChange(file, editBotMemoryFact(file, fact, params.text))
        }
      )
      return params.fact === undefined
        ? ({ alreadyInMemory: stated } satisfies RpcResultByMethod['bots.memory.edit'])
        : {}
    }
  }),
  defineMethod({
    name: 'bots.memory.history',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: FULL_ACCESS_SCOPED },
    params: BotChat,
    handler: async (params, context) => {
      const { runtime } = context
      runtime.parts.bots.records.assertEnabled()
      const { bot } = namedOrCallerBot(params, context)
      const listed = runtime.parts.bots.records.memory.history(bot.id)
      let view = historyViews.get(listed)
      if (!view) {
        view = historyView(runtime, bot, listed)
        historyViews.set(listed, view)
      }
      return { rows: await view }
    }
  }),
  defineMethod({
    name: 'bots.memory.undo',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: FULL_ACCESS_SCOPED },
    params: BotMemoryUndo,
    handler: async (params, context) => {
      context.runtime.parts.bots.records.assertEnabled()
      const { bot } = namedOrCallerBot(params, context)
      return {
        undone: await context.runtime.parts.bots.records.memory.undo(
          bot.id,
          botHomeFolder(bot),
          params.id
        )
      }
    }
  })
]
