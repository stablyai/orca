import { useAppStore } from '@/store'
import type { Bot } from '#shared/bot-types'

/** Opens Bot templates over the app, on `templateId` when given, else on the template it last showed.
 *  `onCreated` hears of a bot made before it closes. */
export function openBotTemplates(templateId?: string, onCreated?: (bot: Bot) => void): void {
  useAppStore.getState().openModal('bot-templates', {
    ...(templateId ? { templateId } : {}),
    ...(onCreated ? { onCreated } : {})
  })
}
