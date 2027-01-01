import { useContext } from 'react'
import { toast } from 'sonner'
import { openBotHome } from '@/lib/bot-catalog'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import type { BotWish } from '#shared/bots/wishes/bot-wish'
import { botWishKey, botWishListTitle, botWishRests } from '#shared/bots/wishes/bot-wish-card'
import { openBotItem } from '../items/opening/bot-item-open'
import { NeedRow, NeedRowBot } from '../needs-you/BotNeedRow'

export function WishNeedRow({ bot, wish }: { bot: Bot; wish: BotWish }): React.JSX.Element {
  const t = useTranslate()
  const inGroup = useContext(NeedRowBot) !== null
  return (
    <NeedRow
      kind={wish.file}
      rests={botWishRests(wish)}
      title={botWishListTitle(wish, t)}
      detail={
        wish.status === 'told'
          ? t('bots.wish.working', '{{name}} is working on it', { name: bot.name })
          : wish.why
      }
      action={{
        label: t('bots.needs.open', 'Open'),
        onOpen: () => {
          const uid = botWishKey(wish.id)
          if (inGroup && routeBotOpen(bot, { kind: 'item', uid })) {
            return
          }
          // A group's panel has no page for another bot's wish.
          if (inGroup && !openBotHome(bot)) {
            toast.error(
              t(
                'bots.accessRequest.failed',
                'Couldn’t open this request. Check your connection, then try again.'
              )
            )
            return
          }
          openBotItem(bot, uid)
        }
      }}
    />
  )
}
