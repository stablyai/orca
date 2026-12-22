import type { Bot } from '../../shared/bot-types'
import { botFallbackMode, effectiveBotFallbackEntries } from '../../shared/bots/bot-fallback-agents'
import type { SharedFallbackAgentsSettings } from '../../shared/settings/shared-fallback-agents'
import { formatFallbackEntry } from '../../shared/settings/fallback-agent-entry-spec'
import { botLastFallbackSides } from '../../shared/bots/bot-last-fallback-sides'

type FallbackBot = Pick<
  Bot,
  'agent' | 'launch' | 'fallbackMode' | 'fallbackAgents' | 'fallbackEntries'
>

/** What a bot does on a usage limit: its mode and the agents it moves its chat to, in order.
 *  `shared` is the host's shared list, or null when the host did not report one. */
export function formatBotFallbackLine(
  bot: FallbackBot,
  shared: SharedFallbackAgentsSettings | null
): string {
  const mode = botFallbackMode(bot)
  if (mode === 'shared' && shared === null) {
    return 'fallback agents: the shared list, which this host did not report.'
  }
  const label = mode === 'shared' ? 'the shared list' : mode === 'own' ? 'its own list' : 'off'
  const entries = effectiveBotFallbackEntries(bot, shared)
  // Each entry as agent[:model[@effort]], the syntax --fallback takes; no model is the default.
  return entries.length > 0
    ? `fallback agents: ${label} (in order, after ${bot.agent}): ${entries.map(formatFallbackEntry).join(', ')}.`
    : `fallback agents: ${label}, so a usage limit never moves its chat off ${bot.agent}.`
}

/** `orca bot show`: the bot's agent setup, its fallback list, and the last agent a limit moved it to. */
export function formatBotShow(
  bot: Pick<Bot, 'name' | 'id' | 'lastFallback'> & FallbackBot,
  shared: SharedFallbackAgentsSettings | null
): string {
  const model = bot.launch?.model ?? 'default model'
  const last = bot.lastFallback
  const sides = last ? botLastFallbackSides(last) : null
  return [
    `${bot.name}  id: ${bot.id}`,
    `agent: ${bot.agent} (${model})`,
    formatBotFallbackLine(bot, shared),
    last && sides
      ? `last fallback: ${sides.from} to ${sides.to} at ${new Date(last.at).toISOString()} (chat ${last.sessionId}); ${sides.to} is the agent that ran.`
      : 'last fallback: none yet.'
  ].join('\n')
}
