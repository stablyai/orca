// One row of an item's Activity, for every kind (comments, answers, status moves, worker reports): a card
// whose header is a 20 px avatar, the author's name (or an event's sentence, which starts with it) and
// the time, and whose body starts flush at the card's padding, in the avatar's column.
import { createContext, forwardRef, useContext, useMemo, useState } from 'react'
import { UserRound } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItemActor } from '../../../../../shared/bots/bot-items'
import { botFallback, botInitial } from '../../../../../shared/bots/bot-avatar-fallback'
import { showsBotItemSenderHeader } from '../../../../../shared/bots/bot-item-actor-name'
import { NativeChatMessageTimestamp } from '../../native-chat/messages/rows/NativeChatMessageTimestamp'
import { BotAvatar, BotAvatarTile } from '../avatars/BotAvatar'
import { useBotAvatarLook } from '../avatars/bot-avatar-image'
import { useBotPictureGenerating } from '../avatars/avatar-generation-requests'
import { BOT_ITEM_RAIL_CARD } from './bot-item-activity-rail'

const GROWN_IN = 'duration-300 animate-in fade-in-0 motion-reduce:animate-none'
const AVATAR = 'size-5 rounded text-2xs'

// The item agent's face, resolved once per timeline so each of its rows doesn't subscribe again.
const OwnFace = createContext<React.ReactNode>(null)

export function BotItemOwnFaceProvider({
  bot,
  children
}: {
  bot: Bot
  children: React.ReactNode
}): React.JSX.Element {
  const look = useBotAvatarLook(bot)
  const generating = useBotPictureGenerating(bot)
  const fallback = botFallback(bot)
  const face = useMemo(
    () => (
      <BotAvatarTile
        src={look.src}
        outfit={look.outfit}
        fallback={fallback}
        generating={generating}
        className={AVATAR}
      />
    ),
    [look.src, look.outfit, fallback, generating]
  )
  return <OwnFace.Provider value={face}>{children}</OwnFace.Provider>
}

/** The item's own agent by its picture; the owner and anyone else by the same tile. */
export function BotItemActorAvatar({
  bot,
  actor,
  name
}: {
  bot: Bot
  actor: Pick<BotItemActor, 'kind'> & { botId?: string }
  name: string
}): React.JSX.Element | null {
  const face = useContext(OwnFace)
  if (!showsBotItemSenderHeader(actor)) {
    return null
  }
  if (actor.kind === 'bot' && actor.botId === bot.id) {
    return <>{face ?? <BotAvatar bot={bot} className={AVATAR} />}</>
  }
  return (
    <BotAvatarTile
      src={null}
      fallback={actor.kind === 'owner' ? <UserRound className="size-3" /> : botInitial(name)}
      className={cn(AVATAR, actor.kind === 'owner' && 'text-muted-foreground')}
    />
  )
}

type CardProps = {
  /** The 20 px slot: an actor's avatar, or a tile for a row no one is known to have written. */
  avatar?: React.ReactNode
  name?: string
  /** An event's whole sentence, its actor first, in place of the name: translations are written around it. */
  heading?: React.ReactNode
  /** Absent on a card for what has not happened yet. */
  at?: number
  /** Beside the name, e.g. a Needs you tag. */
  tag?: React.ReactNode
  /** A row that needs nothing: an answered ask or an event. */
  quiet?: boolean
  /** Opens out of a waiting card in its place: the picture stays put while the rest comes in. */
  grows?: boolean
  children?: React.ReactNode
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'children'>

/** Opaque under the surface's tint so the Activity rail never shows through. */
export const BOT_ITEM_ACTIVITY_CARD_BACKING = 'relative my-1.5 rounded-[12px] bg-sidebar'

/** The card's own surface; `quiet` for a row that needs nothing. */
export function botItemActivityCardSurface(quiet: boolean): string {
  return cn(
    'rounded-[12px] px-4 py-3.5 outline-none focus:ring-2 focus:ring-ring/50',
    // In dark, the muted surface: a tint alone lost the card's edge on the page.
    quiet
      ? 'bg-foreground/[0.032] inset-ring inset-ring-foreground/[0.045]'
      : 'bg-foreground/[0.035] inset-ring inset-ring-border dark:bg-muted'
  )
}

export const BotItemActivityCard = forwardRef<HTMLDivElement, CardProps>(
  function BotItemActivityCard(
    {
      avatar,
      name,
      heading,
      at,
      tag,
      quiet = false,
      grows: opensGrowing = false,
      children,
      className,
      ...surface
    },
    ref
  ) {
    // Kept: dropping the wrapper later would rebuild the answer and close what was opened in it.
    const [grows] = useState(opensGrowing)
    const hasHeader = Boolean(avatar || name || heading || tag)
    return (
      <div className={cn(BOT_ITEM_ACTIVITY_CARD_BACKING, BOT_ITEM_RAIL_CARD)}>
        <div
          ref={ref}
          {...surface}
          data-item-activity-card=""
          className={cn(
            botItemActivityCardSurface(quiet),
            grows &&
              'transition-[background-color,box-shadow] duration-300 ease-out starting:bg-foreground/[0.032] starting:inset-ring-foreground/[0.045] motion-reduce:transition-none dark:starting:bg-foreground/[0.032]',
            className
          )}
        >
          {hasHeader ? (
            <>
              {/* A narrow card moves the time under the name rather than cut the name short. */}
              <div
                className={cn(
                  'flex min-w-0 flex-wrap items-start gap-x-2 gap-y-0.5 text-xs text-muted-foreground',
                  children && !grows && 'mb-1'
                )}
              >
                <div
                  className={cn(
                    'flex min-w-0 gap-2',
                    heading
                      ? 'flex-1 basis-0 items-center @max-[320px]/item-activity:basis-auto'
                      : 'flex-auto items-start'
                  )}
                >
                  {avatar}
                  {heading ? (
                    // Any long word (a path, a URL, a linked ref) wraps, so the page never scrolls sideways.
                    <div className="min-w-0 flex-1 text-[13px] leading-5 [overflow-wrap:anywhere]">
                      {heading}
                    </div>
                  ) : (
                    <div className={cn('flex min-w-0 items-center gap-1.5', grows && GROWN_IN)}>
                      <b
                        title={name}
                        className="min-w-0 truncate text-[13px] leading-5 font-medium text-foreground"
                      >
                        {name}
                      </b>
                      {tag}
                    </div>
                  )}
                </div>
                <NativeChatMessageTimestamp
                  timestamp={at ?? null}
                  className={cn(
                    'ml-auto shrink-0 text-2xs leading-5 text-muted-foreground',
                    grows && GROWN_IN
                  )}
                />
              </div>
              {grows ? (
                <div
                  className={cn(
                    'grid grid-rows-[1fr] transition-[grid-template-rows] ease-out starting:grid-rows-[0fr] motion-reduce:transition-none',
                    GROWN_IN
                  )}
                >
                  <div className="min-h-0 min-w-0 overflow-clip [overflow-clip-margin:6px]">
                    <div className="pt-1">{children}</div>
                  </div>
                </div>
              ) : (
                children
              )}
            </>
          ) : (
            <div className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-0.5">
              <div className="min-w-0 flex-1">{children}</div>
              {/* A narrow list puts the time under the body, matching OrcaEventRow. */}
              <span className="ml-auto flex shrink-0 @max-[380px]/item-activity:ml-0 @max-[380px]/item-activity:basis-full">
                <NativeChatMessageTimestamp
                  timestamp={at ?? null}
                  className="text-2xs leading-[19px] text-muted-foreground"
                />
              </span>
            </div>
          )}
        </div>
      </div>
    )
  }
)
