// A bot's MEMORY.md as Settings and the bot's own commands change it: every change goes through the
// host's memory record, so it lands in history and no turn end undoes it.
import { join } from 'node:path'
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
  BotChatReset,
  BotMemoryBudget,
  BotMemoryEdit,
  BotMemoryForget,
  BotMemoryUndo
} from '../../../../../../shared/rpc-contract/bots-params'
import { botMemoryBudgetBytes, botMemoryStatusOf } from '#shared/bots/soul-memory/bot-memory-budget'
import type {
  BotMemoryAuthor,
  BotMemoryHistoryRow,
  BotMemoryHistoryView
} from '../../../../../../shared/bots/soul-memory/bot-memory-history'
import { botHomeFolder, localBotHomeFilesystem } from '../../../../../bots/workspaces/bot-home'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { namedOrCallerBot } from '../access/caller-bot'
import { readBotChats } from '../chats/chat-list'
import { isAgentRpcCaller } from '../../../callers/rpc-caller-identity'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'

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
  const titles = new Map(
    (await readBotChats(runtime, bot, null, true, 'sessions')).map((chat) => [chat.id, chat.title])
  )
  return rows.map((row) => ({
    ...row,
    chat: 'sessionId' in row.by ? (titles.get(row.by.sessionId) ?? null) : null
  }))
}

/** Who asked for a change that names no chat: the owner in Settings, or an `orca` command. */
function unnamedAuthor({ caller }: Pick<RpcContext, 'caller'>): BotMemoryAuthor {
  return isAgentRpcCaller(caller) ? { kind: 'owner', via: 'cli' } : { kind: 'owner' }
}

async function readMemoryForStatus(
  bot: Parameters<typeof botHomeFolder>[0],
  budgetChanged = false
): Promise<string | null> {
  const path = join(botHomeFolder(bot), 'MEMORY.md')
  const memory = await localBotHomeFilesystem.readText(path)
  if (memory === null && !(await localBotHomeFilesystem.fileMissing(path))) {
    throw new InvalidArgumentError(
      budgetChanged
        ? "The budget changed, but Orca couldn't read this bot's MEMORY.md."
        : "Orca couldn't read this bot's MEMORY.md."
    )
  }
  return memory
}

export const BOT_MEMORY_METHODS = [
  defineMethod({
    name: 'bots.memory.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotChatReset,
    handler: async (params, context) => {
      context.runtime.bots.assertEnabled()
      const { bot } = namedOrCallerBot(params, context)
      const memory = await readMemoryForStatus(bot)
      return botMemoryStatusOf(bot, memory)
    }
  }),
  defineMethod({
    name: 'bots.memory.budget',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotMemoryBudget,
    handler: async (params, context) => {
      context.runtime.bots.assertEnabled()
      const { bot, caller } = namedOrCallerBot(params, context)
      const verifiedSessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId
      const { lookAround } = context.runtime
      if (
        [verifiedSessionId, caller].some(
          (id) => id && (lookAround.botOfLook(id) || lookAround.botOfTidyUp(id))
        )
      ) {
        throw new InvalidArgumentError('Background memory upkeep cannot change the memory budget.')
      }
      let updated = bot
      let changed = false
      if (params.bytes !== undefined) {
        // Reject an unreadable file before changing the budget. Its contents can change in the queue.
        await readMemoryForStatus(bot)
        updated = await context.runtime.bots.update(
          bot.id,
          (current) => {
            if (botMemoryBudgetBytes(current) === params.bytes) {
              return null
            }
            changed = true
            return { memoryBudgetBytes: params.bytes }
          },
          { recordOnly: true }
        )
      }
      const memory = await readMemoryForStatus(updated, changed)
      return { ...botMemoryStatusOf(updated, memory), changed }
    }
  }),
  defineMethod({
    // The one way a fact leaves a bot's MEMORY.md: a turn end puts back any other removal.
    name: 'bots.memory.forget',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotMemoryForget,
    handler: async (params, context) => {
      context.runtime.bots.assertEnabled()
      const { bot, caller } = namedOrCallerBot(params, context)
      return {
        forgot: await context.runtime.bots.memory.forget(
          bot.id,
          botHomeFolder(bot),
          params.fact,
          caller ? { kind: 'bot', sessionId: caller } : unnamedAuthor(context)
        )
      }
    }
  }),
  defineMethod({
    name: 'bots.memory.edit',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotMemoryEdit,
    handler: async (params, context) => {
      context.runtime.bots.assertEnabled()
      const { bot } = namedOrCallerBot(params, context)
      if (params.fact === undefined && params.text.trim() === '') {
        throw new InvalidArgumentError('Missing text')
      }
      // A Quick add the file already states changes nothing and leaves nothing to undo.
      let stated = false
      await context.runtime.bots.memory.change(
        bot.id,
        botHomeFolder(bot),
        unnamedAuthor(context),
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
      return params.fact === undefined ? { alreadyInMemory: stated } : {}
    }
  }),
  defineMethod({
    name: 'bots.memory.history',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotChat,
    handler: async (params, context) => {
      const { runtime } = context
      runtime.bots.assertEnabled()
      const { bot } = namedOrCallerBot(params, context)
      const listed = runtime.bots.memory.history(bot.id)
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
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotMemoryUndo,
    handler: async (params, context) => {
      context.runtime.bots.assertEnabled()
      const { bot } = namedOrCallerBot(params, context)
      return {
        undone: await context.runtime.bots.memory.undo(bot.id, botHomeFolder(bot), params.id)
      }
    }
  })
]
