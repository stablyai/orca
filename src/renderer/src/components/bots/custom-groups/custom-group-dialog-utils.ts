import type { Bot } from '../../../../../shared/bot-types'

export function makeCustomGroupId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
}

export function hasBotToken(botIds: readonly string[], bot: Pick<Bot, 'id' | 'name'>): boolean {
  return botIds.includes(bot.id) || botIds.includes(bot.name)
}

export function toggleBotToken(botIds: readonly string[], bot: Pick<Bot, 'id' | 'name'>): string[] {
  if (hasBotToken(botIds, bot)) {
    return botIds.filter((token) => token !== bot.id && token !== bot.name)
  }
  return [...botIds, bot.id]
}
