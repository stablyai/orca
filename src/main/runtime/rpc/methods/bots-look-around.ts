// Look around over RPC: a look's `orca bot suggest`, the owner's Start and Dismiss, a bot reading
// suggestions, and the bot changing its own Look around when its owner asks in chat.
import {
  BotLookAroundSet,
  BotLookNow,
  BotSuggest,
  BotSuggestionAct,
  BotSuggestionsList,
  BotUpNextSeen,
  type BotLookAroundSetParams,
  type BotSuggestionsListParams,
  type ListedSuggestion
} from '../../../../shared/rpc-contract/bots-look-around-params'
import {
  botLookAround,
  lookAroundSupported,
  LOOK_AROUND_EVERY_LABELS,
  type BotLookAround
} from '../../../../shared/bots/look-around/bot-look-around'
import type { Bot } from '../../../../shared/bot-types'
import { resolve, suggest } from '../../../bots/look-around/bot-look-around-state'
import { listedSuggestions } from '../../../bots/look-around/bot-look-around-up-next'
import { markUpNextSeen, upNextUnseenByBot } from '../../../bots/look-around/bot-look-around-seen'
import { botOfSession } from '../../../bots/chats/bot-session-tabs'
import { runtimeLookAroundRunner } from '../../../bots/look-around/bot-look-around-runtime'
import { noteInChat } from '../../../bots/chats/bot-chat-status-line'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'

/** A session id names a chat only on its own host, so a paired client's claim names none. */
function callerOf(
  callerSessionId: string | undefined,
  context: Pick<RpcContext, 'pairedDeviceId'>
): string | undefined {
  return context.pairedDeviceId === undefined ? callerSessionId : undefined
}

function botById(context: RpcContext, botId: string): Bot {
  const bot = context.runtime.bots.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw new InvalidArgumentError('bot_not_found')
  }
  return bot
}

/** What changed, in the words the chat line shows. */
export function lookAroundChangeText(before: BotLookAround, after: BotLookAround): string {
  if (before.on !== after.on) {
    return after.on ? 'Look around turned on' : 'Look around turned off'
  }
  const parts: string[] = []
  if (before.focus !== after.focus) {
    parts.push(after.focus ? `looks for: ${after.focus}` : 'looks for anything waiting on you')
  }
  if (before.every !== after.every || before.weekdaysOnly !== after.weekdaysOnly) {
    parts.push(
      `${LOOK_AROUND_EVERY_LABELS[after.every]}${after.weekdaysOnly ? ', weekdays' : ', every day'}`
    )
  }
  return parts.length > 0 ? `Look around updated: ${parts.join('; ')}` : 'Look around unchanged'
}

async function setLookAround(params: BotLookAroundSetParams, context: RpcContext) {
  const { runtime } = context
  runtime.bots.assertEnabled()
  const caller = callerOf(params.callerSessionId, context)
  // A look itself only reads, so it can't widen or turn off what it is.
  if (caller && runtime.lookAround.botOfLook(caller)) {
    throw new InvalidArgumentError('Looking around can only read.')
  }
  const bot = params.botId
    ? botById(context, params.botId)
    : caller
      ? botOfSession(runtime.bots, caller)
      : null
  if (!bot) {
    throw new InvalidArgumentError('Name the bot with --bot, or run this from the bot’s chat.')
  }
  if (!lookAroundSupported(bot.agent)) {
    throw new InvalidArgumentError('Look around needs a Claude Code or Codex bot.')
  }
  const { on, every, weekdaysOnly, focus } = params
  // Read as saved, inside the update queue, so an owner's edit in Settings is not undone.
  let before = botLookAround(bot)
  const saved = await runtime.bots.update(bot.id, (current) => {
    before = botLookAround(current)
    return { lookAround: { on, every, weekdaysOnly, focus } }
  })
  const change = lookAroundChangeText(before, botLookAround(saved))
  noteInChat(caller, change)
  return { bot: saved, change }
}

/** Every bot on a host is its one owner's, so a bot may read any of them: one that coordinates
 *  others needs theirs. Read-only: nothing is expired on disk or marked seen. */
function listSuggestions(
  params: BotSuggestionsListParams,
  context: RpcContext
): { suggestions: ListedSuggestion[] } {
  const { runtime } = context
  const caller = callerOf(params.callerSessionId, context)
  const own = params.botId
    ? botById(context, params.botId)
    : caller
      ? botOfSession(runtime.bots, caller)
      : null
  if (!params.all && !own) {
    throw new InvalidArgumentError(
      'Name the bot with --bot or --all, or run this from the bot’s chat.'
    )
  }
  const now = Date.now()
  const status = params.status ?? 'open'
  const bots = params.all ? runtime.bots.list() : own ? [own] : []
  return {
    suggestions: bots.flatMap((bot) =>
      listedSuggestions(runtime.lookAround.get(bot.id), now, status).map((entry) => ({
        ...entry,
        botId: bot.id,
        botName: bot.name
      }))
    )
  }
}

export const BOT_LOOK_AROUND_METHODS = [
  defineMethod({
    name: 'bots.suggest',
    permission: 'workspace',
    share: 'not-shared',
    params: BotSuggest,
    handler: (params, context) => {
      const { runtime } = context
      const caller = callerOf(params.callerSessionId, context)
      const botId = caller ? runtime.lookAround.botOfLook(caller) : null
      if (!caller || !botId) {
        throw new InvalidArgumentError('Only a look-around run can suggest next steps.')
      }
      const { callerSessionId: _caller, ...input } = params
      const outcome = runtime.lookAround.update(botId, (state) => {
        const next = suggest(state, caller, input, Date.now())
        return { state: next.state, result: next.outcome }
      })
      if (!outcome.ok) {
        throw new InvalidArgumentError(outcome.refusal)
      }
      return { suggestion: { id: outcome.suggestion.id, title: outcome.suggestion.title } }
    }
  }),
  defineMethod({
    name: 'bots.suggestions.start',
    permission: 'workspace',
    share: 'not-shared',
    params: BotSuggestionAct,
    handler: (params, context) => {
      botById(context, params.botId)
      const outcome = context.runtime.lookAround.update(params.botId, (state) => {
        const next = resolve(state, params.suggestionId, 'started', Date.now())
        return { state: next.state, result: next.outcome }
      })
      if (!outcome.ok) {
        throw new InvalidArgumentError(outcome.refusal)
      }
      // The client puts this in the bot's message box, unsent.
      return { ask: outcome.suggestion.ask }
    }
  }),
  defineMethod({
    name: 'bots.suggestions.dismiss',
    permission: 'workspace',
    share: 'not-shared',
    params: BotSuggestionAct,
    handler: (params, context) => {
      botById(context, params.botId)
      const outcome = context.runtime.lookAround.update(params.botId, (state) => {
        const next = resolve(state, params.suggestionId, 'dismissed', Date.now())
        return { state: next.state, result: next.outcome }
      })
      if (!outcome.ok) {
        throw new InvalidArgumentError(outcome.refusal)
      }
      return { dismissed: true }
    }
  }),
  defineMethod({
    name: 'bots.suggestions.list',
    permission: 'workspace',
    share: 'not-shared',
    params: BotSuggestionsList,
    handler: listSuggestions
  }),
  defineMethod({
    name: 'bots.lookAround.lookNow',
    permission: 'workspace',
    share: 'not-shared',
    params: BotLookNow,
    handler: (params, context) => {
      context.runtime.bots.assertEnabled()
      const outcome = runtimeLookAroundRunner(context.runtime).lookNow(params.botId)
      if ('refused' in outcome) {
        throw new InvalidArgumentError(`look_now_${outcome.refused}`)
      }
      return outcome
    }
  }),
  defineMethod({
    name: 'bots.upNext.unseen',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    // Each bot's new Up next count, for its sidebar dot and Activity tab.
    handler: (_params, { runtime }) => ({
      unseen: upNextUnseenByBot(runtime.lookAround, runtime.bots.list(), Date.now())
    })
  }),
  defineMethod({
    name: 'bots.upNext.seen',
    permission: 'workspace',
    share: 'not-shared',
    params: BotUpNextSeen,
    handler: (params, context) => {
      botById(context, params.botId)
      context.runtime.lookAround.update(params.botId, (state) => ({
        state: markUpNextSeen(state, Date.now()),
        result: null
      }))
      return { seen: true }
    }
  }),
  defineMethod({
    name: 'bots.lookAround.set',
    permission: 'workspace',
    share: 'not-shared',
    params: BotLookAroundSet,
    handler: setLookAround
  })
]
