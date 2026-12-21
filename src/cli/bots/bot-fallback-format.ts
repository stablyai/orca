import type { Bot } from '../../shared/bot-types'
import { botFallbackMode, effectiveBotFallbackAgents } from '../../shared/bots/bot-fallback-agents'

type FallbackBot = Pick<Bot, 'agent' | 'fallbackMode' | 'fallbackAgents'>

/** What a bot does on a usage limit: its mode and the agents it moves its chat to, in order.
 *  `shared` is the host's shared list, or null when the host did not report one. */
export function formatBotFallbackLine(bot: FallbackBot, shared: readonly string[] | null): string {
  const mode = botFallbackMode(bot)
  if (mode === 'shared' && shared === null) {
    return 'fallback agents: the shared list, which this host did not report.'
  }
  const label = mode === 'shared' ? 'the shared list' : mode === 'own' ? 'its own list' : 'off'
  const agents = effectiveBotFallbackAgents(bot, { sharedFallbackAgents: shared ?? [] })
  return agents.length > 0
    ? `fallback agents: ${label} (in order, after ${bot.agent}): ${agents.join(', ')}.`
    : `fallback agents: ${label}, so a usage limit never moves its chat off ${bot.agent}.`
}

/** `orca bot show`: the bot's agent setup, its fallback list, and the last agent a limit moved it to. */
export function formatBotShow(
  bot: Pick<Bot, 'name' | 'id' | 'launch' | 'lastFallback'> & FallbackBot,
  shared: readonly string[] | null
): string {
  const model = bot.launch?.model ?? 'default model'
  const last = bot.lastFallback
  return [
    `${bot.name}  id: ${bot.id}`,
    `agent: ${bot.agent} (${model})`,
    formatBotFallbackLine(bot, shared),
    last
      ? `last fallback: ${last.from} to ${last.to} at ${new Date(last.at).toISOString()} (chat ${last.sessionId}); ${last.to} is the agent that ran.`
      : 'last fallback: none yet.'
  ].join('\n')
}
