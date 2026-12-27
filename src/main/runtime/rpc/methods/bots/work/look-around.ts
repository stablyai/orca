// Look around over RPC: a look's `orca bot suggest`, the owner's Start and Dismiss, and the bot
// changing its own Look around when its owner asks in chat.
import {
  BotLookAroundSet,
  BotLookNow,
  BotSuggest,
  BotSuggestionAct,
  BotUpNextSeen,
  type BotLookAroundSetParams
} from '../../../../../../shared/rpc-contract/bots-look-around-params'
import {
  botLookAround,
  lookAroundCustomForEdit,
  lookAroundSlotMinutes,
  lookAroundSupported,
  type BotLookAround
} from '../../../../../../shared/bots/look-around/bot-look-around'
import {
  lookAroundEveryLabel,
  lookAroundIntlClock
} from '#shared/bots/look-around/bot-look-around-every-label'
import type { Bot } from '../../../../../../shared/bot-types'
import { resolve } from '../../../../../bots/look-around/bot-look-around-state'
import { suggestFromLook } from '../../../../../bots/look-around/bot-look-around-suggest'
import {
  markUpNextSeen,
  upNextUnseenByBot
} from '../../../../../bots/look-around/bot-look-around-seen'
import { lookAroundNeverStarts } from '../../../../../bots/look-around/bot-look-around-schedule'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { runtimeLookAroundRunner } from '../../../../../bots/look-around/bot-look-around-runtime'
import { noteInChat } from '../../../../../bots/chats/bot-chat-status-line'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'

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

/** The English the chat line shows, with the label's `{{values}}` filled in. */
function plainEnglish(_key: string, fallback: string, values?: Record<string, unknown>): string {
  return fallback.replace(/{{(\w+)}}/g, (_match, name: string) => String(values?.[name] ?? ''))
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
  const hours = lookAroundEveryLabel(after, plainEnglish)
  if (
    hours !== lookAroundEveryLabel(before, plainEnglish) ||
    before.weekdaysOnly !== after.weekdaysOnly
  ) {
    parts.push(`${hours}${after.weekdaysOnly ? ', weekdays' : ', every day'}`)
  }
  if (before.timeZone !== after.timeZone && after.timeZone) {
    parts.push(`times in ${after.timeZone}`)
  }
  return parts.length > 0 ? `Look around updated: ${parts.join('; ')}` : 'Look around unchanged'
}

/** The change, plus a sentence when this bot's start delay means a chosen time never runs. */
function withNeverStarts(change: string, setting: BotLookAround, botId: string): string {
  const never = lookAroundNeverStarts(setting, botId)
  if (never.length === 0) {
    return change
  }
  if (never.length === lookAroundSlotMinutes(setting).length) {
    return `${change}. This bot will never look with these hours, because every start would fall after midnight.`
  }
  const times = never.map(lookAroundIntlClock(undefined)).join(', ')
  return `${change}. This bot never looks at ${times}, because that start would fall after midnight.`
}

export async function setLookAround(params: BotLookAroundSetParams, context: RpcContext) {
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
  const { on, every, weekdaysOnly, focus, custom, timeZone } = params
  // Read as saved, inside the update queue, so an owner's edit in Settings is not undone.
  let before = botLookAround(bot)
  const saved = await runtime.bots.update(bot.id, (current) => {
    before = botLookAround(current)
    const edited = lookAroundCustomForEdit(before, { every, custom })
    if ('problem' in edited) {
      throw new InvalidArgumentError(edited.problem)
    }
    return {
      lookAround: {
        on,
        ...(every && every !== 'custom' ? { every } : {}),
        weekdaysOnly,
        focus,
        timeZone,
        ...(edited.custom ? { custom: edited.custom } : {})
      }
    }
  })
  const after = botLookAround(saved)
  const text = lookAroundChangeText(before, after)
  // Turning it off needs no word about its hours.
  const change = on === false ? text : withNeverStarts(text, after, bot.id)
  noteInChat(caller, change)
  return { bot: saved, change }
}

export const BOT_LOOK_AROUND_METHODS = [
  defineMethod({
    name: 'bots.suggest',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotSuggest,
    handler: (params, context) => {
      const { callerSessionId, ...input } = params
      const outcome = suggestFromLook(
        context.runtime.lookAround,
        callerOf(callerSessionId, context) ?? '',
        input
      )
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
    callers: { phone: 'execution-host', teammate: 'refused' },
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
    callers: { phone: 'execution-host', teammate: 'refused' },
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
    name: 'bots.lookAround.lookNow',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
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
    callers: { phone: 'execution-host', teammate: 'refused' },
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
    callers: { phone: 'execution-host', teammate: 'refused' },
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
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotLookAroundSet,
    handler: setLookAround
  })
]
