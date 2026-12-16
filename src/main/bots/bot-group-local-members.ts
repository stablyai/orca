import type { Bot } from '../../shared/bot-types'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import type { BotGroupRuntime } from './bot-group-runtime'

/** The bots behind these ids, refusing duplicates and bots this host cannot run in a room. */
export function requireGroupBots(
  groups: BotGroupRuntime,
  ids: readonly string[],
  expectedProjectId?: string
): Bot[] {
  groups.runtime.bots.assertEnabled()
  if (new Set(ids).size !== ids.length) {
    throw new BotFailureError('groupBotTwice')
  }
  const roster = groups.runtime.bots.list()
  return ids.map((id) => {
    const bot = roster.find((bot) => bot.id === id)
    if (!bot) {
      throw new BotFailureError('groupBotGone')
    }
    if (bot.hostId !== 'local') {
      throw new BotFailureError('groupLocalOnly')
    }
    if (expectedProjectId && bot.projectId !== expectedProjectId) {
      throw new BotFailureError('groupChanged')
    }
    return bot
  })
}
