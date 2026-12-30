// What a Waiting item waits on, in Activity where the move to Waiting is: the Needs you card's calm
// sibling, on the comment card's surface with no tag and nothing to answer. It names who moved it there;
// when that move is on a page not loaded yet, its tile is the Waiting glyph. Once the item moves on, that
// move reads as a plain event again. Its text is Markdown, so an item it waits on opens from its link.
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotItem, BotItemEvent } from '../../../../../../shared/bots/items/bot-items'
import {
  botItemActorName,
  showsBotItemSenderHeader
} from '../../../../../../shared/bots/items/bot-item-actor-name'
import { BotAvatarTile } from '../../avatars/BotAvatar'
import { BotItemActivityCard, BotItemActorAvatar } from './BotItemActivityCard'
import {
  botItemWaitConsiderPlanned,
  botItemWaitStructuredLine,
  botItemWaitWakeLine
} from '#shared/bots/items/bot-item-wait-wake'
import { BotItemMarkdown } from '../BotItemMarkdown'
import { BotItemStatusIcon } from '../status/BotItemStatusIcon'

export function BotItemWaitCard({
  bot,
  item,
  event,
  text,
  at
}: {
  bot: Bot
  item: BotItem
  /** The move to Waiting, when loaded. */
  event?: BotItemEvent
  text: string
  at: number
}): React.JSX.Element {
  const t = useTranslate()
  const viewerAccountId = useAppStoreKey(
    'orcaProfileAuthStatus',
    (orcaProfileAuthStatus) => orcaProfileAuthStatus?.cloud?.userId
  )
  const title = t('bots.items.activity.waitingOn', 'Waiting on')
  const structured = botItemWaitStructuredLine(item.wait, t)
  const wake = botItemWaitWakeLine(item, t)
  const planned = botItemWaitConsiderPlanned(item, t)
  const attributed = event && showsBotItemSenderHeader(event.actor) ? event : undefined
  const name = attributed ? botItemActorName(attributed, item, t, bot, viewerAccountId) : title
  return (
    <BotItemActivityCard
      role="article"
      aria-label={title}
      avatar={
        attributed ? (
          <BotItemActorAvatar bot={bot} actor={attributed.actor} name={name} />
        ) : (
          <BotAvatarTile
            src={null}
            fallback={<BotItemStatusIcon status="waiting" />}
            className="size-5 rounded"
          />
        )
      }
      name={name}
      at={at}
    >
      {attributed ? (
        <div className="flex items-center gap-1.5 text-[13px] leading-[19px] text-muted-foreground">
          <BotItemStatusIcon status="waiting" />
          {title}
        </div>
      ) : null}
      <BotItemMarkdown text={text} className="min-w-0 [overflow-wrap:anywhere]" />
      {structured ? (
        <p
          className="mt-1 min-w-0 text-[11px] leading-[15px] text-muted-foreground"
          data-bot-item-wait-structured=""
        >
          {structured}
        </p>
      ) : null}
      {wake ? (
        <p
          className="mt-0.5 min-w-0 text-[11px] leading-[15px] text-muted-foreground"
          data-bot-item-wait-wake=""
        >
          {wake}
        </p>
      ) : null}
      {planned ? (
        <p
          className="mt-0.5 min-w-0 text-[11px] leading-[15px] text-muted-foreground/80"
          data-bot-item-consider-planned=""
        >
          {planned}
        </p>
      ) : null}
    </BotItemActivityCard>
  )
}
