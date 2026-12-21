// One row of an item's Activity, for every kind (comments, answers, status moves, worker reports): a card
// whose header is a 20 px avatar, the author's name (or an event's sentence, which starts with it) and
// the time, and whose body starts flush at the card's padding, in the avatar's column.
import { createContext, forwardRef, useContext, useMemo } from 'react'
import { UserRound } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItemActor } from '../../../../../shared/bots/bot-items'
import { botFallback, botInitial } from '../../../../../shared/bots/bot-avatar-fallback'
import { showsBotItemSenderHeader } from '../../../../../shared/bots/bot-item-actor-name'
import { NativeChatMessageTimestamp } from '../../native-chat/messages/rows/NativeChatMessageTimestamp'
import { BotAvatar, BotAvatarTile } from '../BotAvatar'
import { useBotAvatarLook } from '../bot-avatar-image'
import { useBotPictureGenerating } from '../avatar-generation-requests'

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
  at: number
  /** Beside the name, e.g. a Needs you tag. */
  tag?: React.ReactNode
  /** A row that needs nothing: an answered ask or an event. */
  quiet?: boolean
  /** The item's own agent: no header, its avatar leads the first line and the time shows on hover or keyboard focus. */
  avatarInText?: boolean
  children?: React.ReactNode
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'children'>

export const BotItemActivityCard = forwardRef<HTMLDivElement, CardProps>(
  function BotItemActivityCard(
    {
      avatar,
      name,
      heading,
      at,
      tag,
      quiet = false,
      avatarInText = false,
      children,
      className,
      ...surface
    },
    ref
  ) {
    const hasHeader = Boolean(avatar || name || heading || tag)
    const tint = quiet ? 'bg-foreground/[0.032]' : 'bg-foreground/[0.035] dark:bg-muted'
    return (
      // Opaque under the surface's tint so the Activity rail never shows through.
      <div className="relative my-1.5 rounded-[12px] bg-sidebar">
        <div
          ref={ref}
          {...surface}
          data-item-activity-card=""
          className={cn(
            'group/activity-card rounded-[12px] px-4 py-3.5 outline-none focus:ring-2 focus:ring-ring/50',
            // In dark, the muted surface: a tint alone lost the card's edge on the page.
            tint,
            quiet ? 'inset-ring inset-ring-foreground/[0.045]' : 'inset-ring inset-ring-border',
            // A leading list sits beside the avatar as one block, its markers inside it.
            avatarInText &&
              '[&_.native-chat-markdown:first-child>:is(ul,ol):first-child]:overflow-hidden [&_.native-chat-markdown:first-child>:is(ul,ol):first-child]:ps-5',
            className
          )}
        >
          {avatarInText ? (
            <>
              {/* Over the first line's end, faded in from the card's own surface; typing in a field doesn't show it. */}
              <span
                aria-hidden
                className="pointer-events-none absolute top-3.5 right-4 bg-sidebar opacity-0 transition-opacity [mask-image:linear-gradient(to_right,transparent,#000_20px)] group-hover/activity-card:opacity-100 group-focus-visible/activity-card:opacity-100 group-has-[:focus-visible:not(input,textarea)]/activity-card:opacity-100"
              >
                <span
                  className={cn(
                    'flex ps-6',
                    tint,
                    'group-data-[flash=on]/activity-card:bg-foreground/8'
                  )}
                >
                  <NativeChatMessageTimestamp
                    timestamp={at}
                    className="text-2xs leading-[19px] text-muted-foreground"
                  />
                </span>
              </span>
              {/* 19 px tall in the flow: exactly the first line, so nothing after a one-line body moves aside. */}
              <span className="float-left mr-2 -mb-px">{avatar}</span>
              {children}
            </>
          ) : hasHeader ? (
            <>
              {/* A narrow card moves the time under the name rather than cut the name short. */}
              <div
                className={cn(
                  'flex min-w-0 flex-wrap items-start gap-x-2 gap-y-0.5 text-xs text-muted-foreground',
                  children && 'mb-1'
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
                    <div className="flex min-w-0 items-center gap-1.5">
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
                  timestamp={at}
                  className="ml-auto shrink-0 text-2xs leading-5 text-muted-foreground"
                />
              </div>
              {children}
            </>
          ) : (
            <div className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-0.5">
              <div className="min-w-0 flex-1">{children}</div>
              {/* A narrow list puts the time under the body, matching OrcaEventRow. */}
              <span className="ml-auto flex shrink-0 @max-[380px]/item-activity:ml-0 @max-[380px]/item-activity:basis-full">
                <NativeChatMessageTimestamp
                  timestamp={at}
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
