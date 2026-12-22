// What the bot's fallback picker sends: the same bots.update fields `orca bot set --fallback` sends.
import type { Bot } from '../../../../../shared/bot-types'
import {
  type BotFallbackEntry,
  type BotFallbackMode,
  botFallbackFields,
  botOwnFallbackEntries,
  effectiveBotFallbackEntries
} from '../../../../../shared/bots/bot-fallback-agents'
import type { SharedFallbackAgentsSettings } from '../../../../../shared/settings/shared-fallback-agents'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'

type FallbackUpdate = Pick<
  BotUpdateParams['updates'],
  'fallbackMode' | 'fallbackAgents' | 'fallbackEntries'
>
type FallbackBot = Pick<
  Bot,
  'agent' | 'launch' | 'fallbackMode' | 'fallbackAgents' | 'fallbackEntries'
>

/** Picking `mode`. Own starts from the bot's saved own list, else from what it follows now, so the
 *  first switch to own changes nothing until the owner edits it. Null while that seed is unknown
 *  (`shared` null: the shared list has not loaded), so own never saves an empty list by mistake. */
export function botFallbackModeUpdate(
  bot: FallbackBot,
  mode: BotFallbackMode,
  shared: SharedFallbackAgentsSettings | null
): FallbackUpdate | null {
  if (mode !== 'own') {
    return { fallbackMode: mode }
  }
  if (bot.fallbackAgents?.length) {
    return botOwnFallbackUpdate(botOwnFallbackEntries(bot))
  }
  if (shared === null) {
    return null
  }
  return botOwnFallbackUpdate(effectiveBotFallbackEntries(bot, shared))
}

/** An edit of the own list; an empty one stays own (no fallback) rather than turning shared.
 *  Models go in `fallbackEntries` only when an entry has one, so an older host still takes it. */
export function botOwnFallbackUpdate(list: readonly BotFallbackEntry[]): FallbackUpdate {
  const { fallbackAgents = [], fallbackEntries } = botFallbackFields('own', list)
  return { fallbackMode: 'own', fallbackAgents, ...(fallbackEntries ? { fallbackEntries } : {}) }
}
