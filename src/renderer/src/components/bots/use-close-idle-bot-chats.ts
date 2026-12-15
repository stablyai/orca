// Close idle chats…, from the bot row's menu: counts the chats the host would close, asks once, closes them.
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import type { BotIdleChatsClose } from '../../../../shared/rpc-contract/bots-params'
import { botErrorMessage } from './bot-presentation'

const METHOD = 'bots.chats.closeIdle'

export function useCloseIdleBotChats(bot: Bot): () => Promise<void> {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  return async () => {
    try {
      const { closable: count } = await callBotRpc<BotIdleChatsClose>(bot, METHOD, {
        botId: bot.id,
        dryRun: true
      })
      if (count === 0) {
        toast.info(t('bots.row.closeIdleNone', 'No idle chats to close'))
        return
      }
      const confirmed = await confirm({
        title: t('bots.row.closeIdleTitle', 'Close {{count}} idle chats?', {
          count,
          defaultValue_one: 'Close {{count}} idle chat?'
        }),
        description: t(
          'bots.row.closeIdleDescription',
          'They leave the sidebar and their history stays. The Home Chat, working chats, chats open in a tab and chats with open items stay open.'
        ),
        confirmLabel: t('bots.row.closeIdleConfirm', 'Close chats')
      })
      if (!confirmed) {
        return
      }
      const { closed } = await callBotRpc<BotIdleChatsClose>(bot, METHOD, { botId: bot.id })
      toast.success(
        t('bots.row.closeIdleDone', 'Closed {{count}} chats', {
          count: closed,
          defaultValue_one: 'Closed {{count}} chat'
        })
      )
    } catch (error) {
      toast.error(botErrorMessage(error))
    }
  }
}
