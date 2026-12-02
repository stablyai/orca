// One row of an item's Activity, for every kind (comments, answers, status moves, worker reports): a card
// whose header is a 20 px avatar, the author's name and the time, and whose body starts flush at the
// card's padding, in the avatar's column.
import { forwardRef } from 'react'
import { UserRound } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItemActor } from '../../../../../shared/bots/bot-items'
import { botInitial } from '../../../../../shared/bots/bot-avatar-fallback'
import { NativeChatMessageTimestamp } from '../../native-chat/messages/rows/NativeChatMessageTimestamp'
import { BotAvatar, BotAvatarTile } from '../BotAvatar'

const AVATAR = 'size-5 rounded text-2xs'

/** The item's own agent by its picture; the owner and anyone else by the same tile. */
export function BotItemActorAvatar({
  bot,
  actor,
  name
}: {
  bot: Bot
  actor: Pick<BotItemActor, 'kind'> & { botId?: string }
  name: string
}): React.JSX.Element {
  if (actor.kind === 'bot' && actor.botId === bot.id) {
    return <BotAvatar bot={bot} className={AVATAR} />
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
  /** The 20 px slot: an actor's avatar, or the status icon of a row no one wrote. */
  avatar: React.ReactNode
  name: string
  at: number
  /** Beside the name, e.g. a Needs you tag. */
  tag?: React.ReactNode
  /** A row that needs nothing: an answered ask or an event. */
  quiet?: boolean
  children?: React.ReactNode
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'children'>

export const BotItemActivityCard = forwardRef<HTMLDivElement, CardProps>(
  function BotItemActivityCard(
    { avatar, name, at, tag, quiet = false, children, className, ...surface },
    ref
  ) {
    return (
      // Opaque under the surface's tint so the Activity rail never shows through.
      <div className="relative my-1.5 rounded-[12px] bg-sidebar">
        <div
          ref={ref}
          {...surface}
          className={cn(
            'rounded-[12px] px-4 py-3.5 outline-none focus:ring-2 focus:ring-ring/50',
            // In dark, the muted surface: a tint alone lost the card's edge on the page.
            quiet
              ? 'bg-foreground/[0.032] inset-ring inset-ring-foreground/[0.045]'
              : 'bg-foreground/[0.035] inset-ring inset-ring-border dark:bg-muted',
            className
          )}
        >
          <div className="mb-1 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            {avatar}
            <div className="flex min-w-0 flex-auto items-center gap-1.5">
              <b className="min-w-0 truncate text-[13px] leading-5 font-medium text-foreground">
                {name}
              </b>
              {tag}
            </div>
            <NativeChatMessageTimestamp
              timestamp={at}
              className="ml-auto shrink-0 text-2xs text-muted-foreground"
            />
          </div>
          {children}
        </div>
      </div>
    )
  }
)
