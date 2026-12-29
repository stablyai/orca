import { useCallback } from 'react'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { persistConfirmationSkipPreference } from '@/lib/confirmation/confirmation-skip-preference'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { Bot } from '#shared/bot-types'

/** A new Home Chat drops only the conversation, so the owner hears what stays before it goes. */
export function useConfirmNewHomeChat(): (bot: Pick<Bot, 'name'>) => Promise<boolean> {
  const confirm = useConfirmationDialog()
  return useCallback(
    async (bot) => {
      if (useAppStore.getState().settings?.skipNewHomeChatConfirm) {
        return true
      }
      let dontAskAgain = false
      const confirmed = await confirm({
        title: translate('bots.newHomeChat.title', 'Start a new Home Chat?'),
        description: translate(
          'bots.newHomeChat.description',
          '{{name}} keeps its soul and memory, but not this conversation.',
          { name: bot.name }
        ),
        confirmLabel: translate('bots.newHomeChat.action', 'New Home Chat'),
        dontAskAgain: {
          onConfirmed: () => {
            dontAskAgain = true
          }
        }
      })
      if (confirmed && dontAskAgain) {
        persistConfirmationSkipPreference('skipNewHomeChatConfirm')
      }
      return confirmed
    },
    [confirm]
  )
}
