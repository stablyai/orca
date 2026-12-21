// What the bot's fallback picker sends: the same bots.update fields `orca bot set --fallback` sends.
import type { Bot } from '../../../../../shared/bot-types'
import {
  type BotFallbackMode,
  effectiveBotFallbackAgents
} from '../../../../../shared/bots/bot-fallback-agents'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'

type FallbackUpdate = Pick<BotUpdateParams['updates'], 'fallbackMode' | 'fallbackAgents'>

/** Picking `mode`. Own starts from the bot's saved own list, else from what it follows now, so the
 *  first switch to own changes nothing until the owner edits it. */
export function botFallbackModeUpdate(
  bot: Pick<Bot, 'agent' | 'fallbackMode' | 'fallbackAgents'>,
  mode: BotFallbackMode,
  sharedList: readonly string[]
): FallbackUpdate {
  if (mode !== 'own') {
    return { fallbackMode: mode }
  }
  const own = bot.fallbackAgents?.length
    ? [...bot.fallbackAgents]
    : effectiveBotFallbackAgents(bot, { sharedFallbackAgents: sharedList })
  return { fallbackMode: 'own', fallbackAgents: own }
}

/** An edit of the own list; an empty one stays own (no fallback) rather than turning shared. */
export function botOwnFallbackUpdate(list: Bot['fallbackAgents']): FallbackUpdate {
  return { fallbackMode: 'own', fallbackAgents: [...(list ?? [])] }
}
