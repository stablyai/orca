// Close idle chats…, from the bot row's menu: counts the chats the host would close, asks once, closes them.
import { toast } from 'sonner'
import {
  useConfirmationDialog,
  type ConfirmationDialogContextValue
} from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { botRefKey, callBotRpc } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import type { BotIdleChatsClose } from '../../../../shared/rpc-contract/bots-params'
import { botErrorMessage } from './bot-presentation'

const METHOD = 'bots.chats.closeIdle'

// Outlives the menu, so a second pick while a call runs can't queue a second, stale confirmation.
// Never held across the (modal) confirmation, which may never settle if its provider unmounts.
const running = new Set<string>()

async function exclusive<T>(key: string, work: () => Promise<T>): Promise<T | null> {
  if (running.has(key)) {
    return null
  }
  running.add(key)
  try {
    return await work()
  } finally {
    running.delete(key)
  }
}

async function closeIdleBotChats(
  bot: Bot,
  t: Translate,
  confirm: ConfirmationDialogContextValue
): Promise<void> {
  const key = botRefKey(bot)
  const call = (dryRun: boolean) =>
    exclusive(key, () =>
      callBotRpc<BotIdleChatsClose>(
        bot,
        METHOD,
        dryRun ? { botId: bot.id, dryRun } : { botId: bot.id }
      )
    )
  try {
    const counted = await call(true)
    if (!counted) {
      return
    }
    const count = counted.closable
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
    const result = confirmed ? await call(false) : null
    if (result) {
      toast.success(
        t('bots.row.closeIdleDone', 'Closed {{count}} chats', {
          count: result.closed,
          defaultValue_one: 'Closed {{count}} chat'
        })
      )
    }
  } catch (error) {
    toast.error(botErrorMessage(error))
  }
}

export function useCloseIdleBotChats(bot: Bot): () => Promise<void> {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  return () => closeIdleBotChats(bot, t, confirm)
}
