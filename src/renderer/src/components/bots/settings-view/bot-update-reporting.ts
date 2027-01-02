import { toast } from 'sonner'
import { updateBot } from '@/lib/bot-catalog'
import type { BotRef } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'
import { botErrorMessage } from '../core/bot-presentation'

/** Saves a bot change; a refusal is reported in a toast and resolves to null. */
export function updateBotReporting(
  bot: BotRef & Pick<Bot, 'projectId'>,
  updates: Parameters<typeof updateBot>[1]
): Promise<Bot | null> {
  // A grant is for the project it was drawn under, which may have changed on the host since.
  const forProjectId = updates.projectSecretGrants ? (bot.projectId ?? null) : undefined
  return updateBot(bot, updates, forProjectId).catch((error: unknown) => {
    toast.error(botErrorMessage(error))
    return null
  })
}
