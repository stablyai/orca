import type { Bot } from '#shared/bot-types'
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import type { BotController } from '../core/bot-controller'

/** The local bots behind these ids, refusing duplicates and bots this host cannot run in a room. */
export function requireLocalGroupBots(
  records: Pick<BotController, 'assertEnabled' | 'list'>,
  ids: readonly string[]
): Bot[] {
  records.assertEnabled()
  if (new Set(ids).size !== ids.length) {
    throw new BotFailureError('groupBotTwice')
  }
  const bots = records.list()
  return ids.map((id) => {
    const bot = bots.find((entry) => entry.id === id)
    if (!bot) {
      throw new BotFailureError('groupBotGone')
    }
    if (bot.hostId !== 'local') {
      throw new BotFailureError('groupLocalOnly')
    }
    return bot
  })
}
