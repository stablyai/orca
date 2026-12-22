import type { Bot } from '../../shared/bot-types'
import type { BotControllerDependencies } from './bot-controller'
import { persistBotStore, type BotStore } from './bot-controller-store'

/** A protected bot stays on its host: bots.delete refuses until the owner clears the flag. */
export function assertBotNotProtected(bot: Pick<Bot, 'name' | 'protected'>): void {
  if (bot.protected) {
    throw new Error(
      `Bot "${bot.name}" is protected from deletion. Clear it with bots.update ({ protected: false }) before deleting the bot.`
    )
  }
}

/** Commits a saved protection change now: a crash inside the save debounce would bring back the old one.
 *  If that fails, the old protection returns, so a refused clear never leaves the bot deletable. */
export async function persistBotProtection(
  store: BotStore,
  previous: Bot['protected'],
  saved: Bot,
  deps: Pick<BotControllerDependencies, 'notifyBotsWritten'>
): Promise<void> {
  await persistBotStore(store).catch(async (error: unknown) => {
    store.saveBot({ ...saved, protected: previous })
    deps.notifyBotsWritten(false)
    await persistBotStore(store).catch(() => undefined)
    throw error
  })
}
