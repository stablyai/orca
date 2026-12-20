import type { Bot } from '../../shared/bot-types'

/** What a bot does on a usage limit: the agents it moves its chat to, in order, or that it stops. */
export function formatBotFallbackLine(bot: Pick<Bot, 'agent' | 'fallbackAgents'>): string {
  const agents = bot.fallbackAgents ?? []
  return agents.length > 0
    ? `fallback agents (in order, after ${bot.agent}): ${agents.join(', ')}.`
    : `fallback agents: none, so it stops when ${bot.agent} hits a usage limit.`
}

/** `orca bot show`: the bot's agent setup, its fallback list, and the last agent a limit moved it to. */
export function formatBotShow(
  bot: Pick<Bot, 'name' | 'id' | 'agent' | 'launch' | 'fallbackAgents' | 'lastFallback'>
): string {
  const model = bot.launch?.model ?? 'default model'
  const last = bot.lastFallback
  return [
    `${bot.name}  id: ${bot.id}`,
    `agent: ${bot.agent} (${model})`,
    formatBotFallbackLine(bot),
    last
      ? `last fallback: ${last.from} to ${last.to} at ${new Date(last.at).toISOString()} (chat ${last.sessionId}); ${last.to} is the agent that ran.`
      : 'last fallback: none yet.'
  ].join('\n')
}
