import { toast } from 'sonner'
import { saveBotUpdate, updateBot } from '@/lib/bot-catalog'
import type { BotRef } from '@/lib/bot-hosts'
import type { BotRosterRef } from '../../../../shared/bot-roster'
import type { Bot } from '../../../../shared/bot-types'
import { botErrorMessage } from './bot-presentation'

/** Saves a bot change; a refusal is reported in a toast and resolves to null. */
export function updateBotReporting(
  bot: BotRef,
  updates: Parameters<typeof updateBot>[1]
): Promise<Bot | null> {
  return updateBot(bot, updates).catch((error: unknown) => {
    toast.error(botErrorMessage(error))
    return null
  })
}

/** Saves who a bot reports to, and resolves to the reports its host says moved with it: none when the
 *  host names none, or when it refused, which a toast reports. */
export function updateBotReportsTo(bot: BotRef, reportsTo: string | null): Promise<BotRosterRef[]> {
  return saveBotUpdate(bot, { reportsTo }).then(
    (result) => result.moved ?? [],
    (error: unknown) => {
      toast.error(botErrorMessage(error))
      return []
    }
  )
}
