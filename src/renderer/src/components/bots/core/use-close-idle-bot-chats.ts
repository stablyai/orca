// Close idle chats…, from the bot row's menu: counts the chats the host would close, asks once, closes them.
import { toast } from 'sonner'
import {
  useConfirmationDialog,
  type ConfirmationDialogContextValue
} from '@/lib/confirmation/confirmation-dialog-context'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { botRefKey, callBotRpc } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotIdleChatsClose } from '../../../../../shared/rpc-contract/bots-params'
import { botErrorMessage } from './bot-presentation'

const METHOD = 'bots.chats.closeIdle'

// Per bot, outliving the menu: a new pick dismisses the last pick's prompt, queued or showing, so
// only one confirmation is ever live and one whose provider unmounted can't block later picks.
const picks = new Map<string, AbortController>()
const closing = new Set<string>()

async function closeIdleBotChats(
  bot: Bot,
  t: Translate,
  confirm: ConfirmationDialogContextValue
): Promise<void> {
  const key = botRefKey(bot)
  if (closing.has(key)) {
    return
  }
  picks.get(key)?.abort()
  const pick = new AbortController()
  picks.set(key, pick)
  try {
    const { closable: count } = await callBotRpc<BotIdleChatsClose>(bot, METHOD, {
      botId: bot.id,
      dryRun: true
    })
    if (pick.signal.aborted) {
      return
    }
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
      confirmLabel: t('bots.row.closeIdleConfirm', 'Close chats'),
      signal: pick.signal
    })
    if (!confirmed || pick.signal.aborted || closing.has(key)) {
      return
    }
    closing.add(key)
    try {
      const { closed } = await callBotRpc<BotIdleChatsClose>(bot, METHOD, { botId: bot.id })
      toast.success(
        t('bots.row.closeIdleDone', 'Closed {{count}} chats', {
          count: closed,
          defaultValue_one: 'Closed {{count}} chat'
        })
      )
    } finally {
      closing.delete(key)
    }
  } catch (error) {
    // A newer pick owns the feedback now; this one's failure is stale.
    if (!pick.signal.aborted) {
      toast.error(botErrorMessage(error))
    }
  } finally {
    if (picks.get(key) === pick) {
      picks.delete(key)
    }
  }
}

export function useCloseIdleBotChats(bot: Bot): () => Promise<void> {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  return () => closeIdleBotChats(bot, t, confirm)
}
