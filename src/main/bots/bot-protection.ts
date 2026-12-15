import type { Bot } from '../../shared/bot-types'

/** A protected bot stays on its host: bots.delete refuses until the owner clears the flag. */
export function assertBotNotProtected(bot: Pick<Bot, 'name' | 'protected'>): void {
  if (bot.protected) {
    throw new Error(
      `Bot "${bot.name}" is protected from deletion. Clear it with bots.update ({ protected: false }) before deleting the bot.`
    )
  }
}
