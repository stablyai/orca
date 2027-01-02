// Where the answer to the owner's newest comment will show: until then, a faint card with the agent's
// picture and what its chat is doing. The answer's card opens in its place (BotItemActivityCard `grows`).
import { useLayoutEffect, useState } from 'react'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import type { Bot } from '#shared/bot-types'
import type { BotItem, BotItemEvent } from '#shared/bots/items/bot-items'
import { BotItemActivityCard, BotItemActorAvatar } from './BotItemActivityCard'
import { BOT_ITEM_RAIL_OVER } from './bot-item-activity-rail'
import { useBotItemCommentWait } from './use-bot-item-comment-wait'

// Stepped: a wait can last an hour, and each step is one small repaint.
const SHIMMER = 'shimmer shimmer-duration-2400 shimmer-steps-30 motion-reduce:animate-none'

export function BotItemCommentWaitCard({
  bot,
  item,
  comment,
  held,
  room,
  onShown
}: {
  bot: Bot
  item: BotItem
  comment: BotItemEvent
  /** The comment was sent in this view: the card's room is there with it, so nothing moves later. */
  held: boolean
  /** Whether its room stays while it says nothing: not above another line, which would leave a hole. */
  room: boolean
  /** Whether the card is there to see, each time that changes. */
  onShown: (commentId: string, shown: boolean) => void
}): React.JSX.Element {
  const text = useBotItemCommentWait(bot, item, comment, held)
  const [lastText, setLastText] = useState(text)
  if (text !== null && text !== lastText) {
    setLastText(text)
  }
  const waiting = text !== null
  useLayoutEffect(() => onShown(comment.id, waiting), [waiting, onShown, comment.id])
  return (
    <div role="status" ref={observeOffscreenAnimation} className={BOT_ITEM_RAIL_OVER}>
      {waiting || (room && (held || lastText !== null)) ? (
        // With nothing to say, one line's room stays.
        <div
          aria-hidden={!waiting}
          className={cn(
            'transition-opacity duration-240 motion-reduce:transition-none',
            !waiting && 'opacity-0'
          )}
        >
          <BotItemActivityCard
            quiet
            avatar={
              <BotItemActorAvatar
                bot={bot}
                actor={{ kind: 'bot', botId: bot.id }}
                name={bot.name}
              />
            }
            heading={
              <span
                key={lastText}
                className="duration-240 animate-in fade-in-0 motion-reduce:animate-none"
              >
                <span className={waiting ? SHIMMER : undefined}>{lastText}</span>
              </span>
            }
          />
        </div>
      ) : null}
    </div>
  )
}
