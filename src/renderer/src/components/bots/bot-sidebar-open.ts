import { toast } from 'sonner'
import type { Bot } from '../../../../shared/bot-types'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { botErrorMessage } from './bot-presentation'

/** Opens Home's current chat before a sidebar caller advances its own UI. */
export async function openBotFromSidebar(bot: Bot, onOpened: () => void): Promise<boolean> {
  try {
    if (!(await openBotHomeTab(bot))) {
      return false
    }
    onOpened()
    return true
  } catch (error) {
    toast.error(botErrorMessage(error))
    return false
  }
}
