import { join } from 'node:path'
import { parseBotMemoryFacts, type BotMemoryFact } from '../../shared/bot-memory-lines'
import type { BotControllerDependencies } from './bot-controller'
import { requireBotStore, requireStoredBot } from './bot-controller-store'
import { botHomeFolder } from './bot-home'

export async function readBotMemoryFacts(
  deps: BotControllerDependencies,
  botId: string
): Promise<BotMemoryFact[]> {
  const bot = requireStoredBot(requireBotStore(deps.getStore()), botId)
  const file = await deps.filesystem.readText(
    join(botHomeFolder(bot, deps.botsRoot()), 'MEMORY.md')
  )
  if (file === null) {
    throw new Error('Cannot read this bot’s MEMORY.md. It may be missing or unreadable.')
  }
  return parseBotMemoryFacts(file)
}
