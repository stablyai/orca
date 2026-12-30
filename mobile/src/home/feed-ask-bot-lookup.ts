import type { ActivityBotRow } from '../activity/activity-entries'
import { hostBotsKey } from '../bots/core/host-bots-key'
import type { HomeBotRow } from './bots/home-bot-row-views'
import type { FeedAsk } from './use-feed-asks'

function botRouteKey(computerKey: string, botId: string): string {
  return JSON.stringify([computerKey, botId])
}

function botsByRoute(bots: readonly HomeBotRow[]): Map<string, ActivityBotRow> {
  const byRoute = new Map<string, ActivityBotRow>()
  for (const bot of bots) {
    if (bot.kind === 'bot') {
      byRoute.set(botRouteKey(bot.computerKey, bot.bot.id), bot)
    }
  }
  return byRoute
}

export function feedAskBotLookup(bots: readonly HomeBotRow[]) {
  let byRoute: Map<string, ActivityBotRow> | undefined
  return (ask: FeedAsk): ActivityBotRow | undefined => {
    if (ask.kind !== 'agent') {
      return ask.bot
    }
    const { entry, hostId } = ask.row
    if (!entry.bot) {
      return undefined
    }
    // Bot IDs can repeat across computers, including servers reached through the same pairing.
    byRoute ??= botsByRoute(bots)
    return byRoute.get(botRouteKey(hostBotsKey(hostId, entry.executionHost?.id), entry.bot.id))
  }
}
