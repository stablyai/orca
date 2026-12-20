import { useCallback } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import type { Bot } from '../../../../../shared/bot-types'
import {
  botAskerKeys,
  botOtherAskers,
  googleWhoCanAskWarning
} from '../../../../../shared/google/google-who-can-ask-warning'
import { botErrorMessage, botFailureOf } from '../bot-presentation'
import { setBotGoogle, type GoogleBotRead } from './set-bot-google'
import type { BotOnHost } from '@/lib/bot-hosts'
import { googleEmailKey } from '../../../../../shared/google/google-bot-accounts'

/**
 * Turning Google on, or adding an account, lets everyone in the bot's Who can ask use it through the
 * bot, so it is confirmed first when anyone besides the owner can ask. Resolves whether it was saved;
 * throws when the host refused it because the bot's accounts changed meanwhile.
 */
export type TurnOnBotGoogle = (
  bot: Pick<Bot, 'id' | 'name' | 'members' | 'google'> & BotOnHost,
  /** Only these accounts; absent is every account. */
  accounts?: readonly string[],
  /** The bot's Google as the caller read it: the host refuses the save if it changed meanwhile. */
  basedOn?: GoogleBotRead,
  /** The host accounts the owner saw, so an older host can't turn the list into every account. */
  shownAccounts?: readonly string[]
) => Promise<boolean>

export function useTurnOnBotGoogle(): TurnOnBotGoogle {
  const confirm = useConfirmationDialog()
  return useCallback(
    async (bot, accounts, basedOn, shownAccounts) => {
      const warning = googleWhoCanAskWarning(bot.name, botOtherAskers(bot))
      // The askers the warning named: the host keeps Google off if Who can ask changed meanwhile.
      const confirmedAskers = botAskerKeys(bot)
      // Adding to a bot that has Google already names the account it would now reach.
      const had = basedOn?.accounts?.map(googleEmailKey) ?? []
      const adding = bot.google
        ? accounts?.find((email) => !had.includes(googleEmailKey(email)))
        : undefined
      if (
        warning &&
        !(await confirm({
          surface: 'security',
          title: adding
            ? translate('bots.google.addAccount.title', 'Let {{name}} use {{email}}?', {
                name: bot.name,
                email: adding
              })
            : translate('bots.google.turnOn.title', 'Turn on Google for {{name}}?', {
                name: bot.name
              }),
          description: warning,
          confirmLabel: adding
            ? translate('bots.google.addAccount.confirm', 'Allow')
            : translate('bots.google.turnOn.confirm', 'Turn on'),
          confirmVariant: 'destructive'
        }))
      ) {
        return false
      }
      try {
        await setBotGoogle(bot, true, {
          ...(accounts ? { accounts } : {}),
          confirmedAskers,
          ...(basedOn ? { basedOn } : {}),
          ...(shownAccounts ? { shownAccounts } : {})
        })
        return true
      } catch (error) {
        if (botFailureOf(error)?.code === 'googleAccountsChanged') {
          throw error
        }
        toast.error(botErrorMessage(error))
        return false
      }
    },
    [confirm]
  )
}
