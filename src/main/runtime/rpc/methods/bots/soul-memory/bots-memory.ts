// A bot's MEMORY.md as Settings and the bot's own commands change it: every change goes through the
// host's memory record, so it lands in history and no turn end undoes it.
import {
  botMemoryChange,
  botMemoryDate,
  type BotMemoryFact,
  botMemoryLineKey,
  editBotMemoryFact,
  parseBotMemoryFacts
} from '../../../../../../shared/bot-memory-lines'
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
import { botHomeFolder } from '../../../../../bots/workspaces/bot-home'
import { namedOrCallerBot } from '../access/caller-bot'
import { readBotChats } from '../chats/chat-list'
import { isAgentRpcCaller } from '../../../callers/rpc-caller-identity'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

// Older clients keep a date before U+FF1A, | or U+FF5C in a fact's words, or keep a
// space-padded | / U+FF5C prefix after a date.
const LEGACY_ATTACHED_DATE = /^\d{4}-\d{2}-\d{2}(?:\uFF1A|[|\uFF5C]\s*\S)/
const LEGACY_SPACED_PIPE = /^[|\uFF5C]\s+/
const FACT_BULLET = /^\s*[-*]\s+(.*)$/
const SPACE_DATED_BODY = /^\d{4}-\d{2}-\d{2}\s+(.*)$/
const SOURCE_SEPARATOR = ' · from: '

function rawLineBody(raw: string): string {
  const listed = FACT_BULLET.exec(raw)
  const body = (listed ? listed[1] : raw).trim()
  const at = body.lastIndexOf(SOURCE_SEPARATOR)
  return at > 0 ? body.slice(0, at).trim() : body
}

type EditedFactTarget = {
  fact: BotMemoryFact
  nextText: string
}

function findLegacyEditedFact(
  facts: readonly BotMemoryFact[],
  lines: readonly string[],
  sent: string,
  nextText: string
): EditedFactTarget | undefined {
  if (LEGACY_ATTACHED_DATE.test(sent)) {
    const dated = facts.find((entry) => rawLineBody(lines[entry.line]) === sent)
    return dated && { fact: { ...dated, date: null }, nextText }
  }
  if (LEGACY_SPACED_PIPE.test(sent)) {
    const dated = facts.find((entry) => {
      if (entry.date === null) {
        return false
      }
      const match = SPACE_DATED_BODY.exec(rawLineBody(lines[entry.line]))
      return match !== null && match[1] === sent
    })
    return (
      dated && {
        fact: dated,
        // Older clients echo back the space-padded pipe separator as part of the text.
        nextText: nextText.trim().replace(LEGACY_SPACED_PIPE, '')
      }
    )
  }
  return undefined
}

function findEditedFact(
  file: string,
  sent: string,
  nextText: string
): EditedFactTarget | undefined {
  const facts = parseBotMemoryFacts(file)
  const exact = facts.find((entry) => entry.text === sent)
  const legacy =
    LEGACY_ATTACHED_DATE.test(sent) || LEGACY_SPACED_PIPE.test(sent)
      ? findLegacyEditedFact(facts, file.split(/\r?\n/), sent, nextText)
      : undefined
  if (exact && legacy && exact.line !== legacy.fact.line) {
    return undefined
  }
  return exact ? { fact: exact, nextText } : legacy
}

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

/** Who asked for a change that names no chat: the owner in Settings, or an `orca` command. */
function unnamedAuthor({ caller }: Pick<RpcContext, 'caller'>): BotMemoryAuthor {
  return isAgentRpcCaller(caller) ? { kind: 'owner', via: 'cli' } : { kind: 'owner' }
}

export const BOT_MEMORY_METHODS = [
  defineMethod({
    // The one way a fact leaves a bot's MEMORY.md: a turn end puts back any other removal.
    name: 'bots.memory.forget',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotMemoryForget,
    handler: async (params, context) => {
      context.runtime.parts.bots.records.assertEnabled()
      const { bot, caller } = namedOrCallerBot(params, context)
      return {
        forgot: await context.runtime.parts.bots.records.memory.forget(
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
        unnamedAuthor(context),
        (file) => {
          if (params.fact === undefined) {
            const asked = quickAddBotMemoryChange(file, params.text, botMemoryDate(new Date()))
            stated = asked.stated
            return asked.change
          }
          const target = findEditedFact(file, params.fact, params.text)
          if (!target) {
            throw new InvalidArgumentError(
              'That memory changed meanwhile. Open it again to edit it.'
            )
          }
          const { fact, nextText } = target
          const edited = editBotMemoryFact(file, fact, nextText)
          const change = botMemoryChange(file, edited)
          const beforeLines = file.split(/\r?\n/)
          const afterLines = edited.split(/\r?\n/)
          const oldKey = botMemoryLineKey({ line: beforeLines[fact.line], after: null })
          const newKey =
            afterLines.length === beforeLines.length
              ? botMemoryLineKey({ line: afterLines[fact.line], after: null })
              : null
          // A key-changing edit that removes nothing means another line shares the old fact key;
          // applying it would append a duplicate or silently no-op instead of replacing the line.
          if (oldKey !== newKey && change.removed.length === 0) {
            throw new InvalidArgumentError(
              'That memory changed meanwhile. Open it again to edit it.'
            )
          }
          return change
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
    callers: { phone: 'execution-host', teammate: 'refused' },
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
    callers: { phone: 'execution-host', teammate: 'refused' },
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
