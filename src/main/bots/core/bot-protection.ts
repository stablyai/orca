import type { Bot } from '#shared/bot-types'
import type { BotControllerDependencies } from './bot-controller'
import {
  persistBotStore,
  requireBotStore,
  requireStoredBot,
  type BotStore
} from './bot-controller-store'
import type { BotDeletionsInFlight } from './bot-delete'
import { profileStateWriterFailureOutcome } from '../../persistence/profile-state/writer/profile-state-writer-errors'

/** A protected bot stays on its host: bots.delete refuses until the owner clears the flag. */
export function assertBotNotProtected(bot: Pick<Bot, 'name' | 'protected'>): void {
  if (bot.protected) {
    throw new Error(
      `Bot "${bot.name}" is protected from deletion. Clear it with bots.update ({ protected: false }) before deleting the bot.`
    )
  }
}

/** Saves the owner's choice in the profile alone, for the controller to run in its queue. The home is
 *  never read: one that now holds another bot must not keep this bot from being unprotected and removed. */
export async function saveBotProtection(
  deps: Pick<BotControllerDependencies, 'getStore' | 'notifyBotsWritten'>,
  deleting: BotDeletionsInFlight,
  botId: string,
  value: boolean
): Promise<Bot> {
  const store = requireBotStore(deps.getStore())
  const bot = requireStoredBot(store, botId)
  if (value) {
    deleting.assertMayProtect(bot)
  }
  const next: Bot = { ...bot, protected: value, updatedAt: Date.now() }
  store.saveBot(next)
  deps.notifyBotsWritten(false)
  await persistBotProtection(store, bot.protected, next, deps)
  return next
}

/** Commits a saved protection change now: a crash inside the save debounce would bring back the old one.
 *  If that fails, the old protection returns. A change that may be on disk and can't be undone there is
 *  reported as unconfirmed: after a restart the bot may have it. */
async function persistBotProtection(
  store: BotStore,
  previous: Bot['protected'],
  saved: Bot,
  deps: Pick<BotControllerDependencies, 'notifyBotsWritten'>
): Promise<void> {
  await persistBotStore(store).catch(async (error: unknown) => {
    store.saveBot({ ...saved, protected: previous })
    deps.notifyBotsWritten(false)
    const undone = await persistBotStore(store).then(
      () => true,
      () => false
    )
    if (!undone && profileStateWriterFailureOutcome(error) === 'indeterminate') {
      throw new Error(
        `Orca couldn't confirm whether the deletion protection change for bot "${saved.name}" was saved. It may take effect after a restart, so check it again after Orca restarts.`,
        { cause: error }
      )
    }
    throw error
  })
}
