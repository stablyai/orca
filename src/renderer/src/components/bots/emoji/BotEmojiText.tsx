// Text of a bot, such as an item title, with its custom emoji drawn for their `:name:`.
import { Fragment, useState } from 'react'
import type { Bot } from '#shared/bot-types'
import { splitBotCustomEmoji, type BotCustomEmoji } from '#shared/bots/emoji/bot-custom-emoji'
import type { BotSearchRange } from '#shared/bots/sidebar/bot-sidebar-search'
import { cn } from '@/lib/class-names'
import { BotSearchMarkedText, MARK_CLASS } from '../sidebar/rows/BotSearchResultRow'
import { useBotEmojiSrc } from './bot-emoji-image'

const NO_RANGES: readonly BotSearchRange[] = []

type EmojiBot = Pick<Bot, 'id' | 'hostId' | 'customEmoji'>

/** One emoji at the height of the text around it; `fallback` stays until there is a picture to show. */
export function BotEmojiImage({
  bot,
  emoji,
  fallback,
  className
}: {
  bot: EmojiBot
  emoji: BotCustomEmoji
  fallback: React.ReactNode
  className?: string
}): React.JSX.Element {
  const src = useBotEmojiSrc(bot, emoji)
  const [broken, setBroken] = useState<string | null>(null)
  if (!src || src === broken) {
    return <>{fallback}</>
  }
  const code = `:${emoji.name}:`
  return (
    <img
      src={src}
      alt={code}
      title={code}
      draggable={false}
      className={cn('inline-block size-[1.3em] object-contain align-[-0.3em]', className)}
      onError={() => setBroken(src)}
    />
  )
}

export function BotEmojiText({
  bot,
  text,
  ranges = NO_RANGES
}: {
  bot: EmojiBot
  text: string
  /** What a search matched in `text`. */
  ranges?: readonly BotSearchRange[]
}): React.JSX.Element {
  return (
    <>
      {splitBotCustomEmoji(text, bot.customEmoji).map((part) => {
        const marks = ranges
          .map(({ start, end }) => ({
            start: Math.max(start - part.start, 0),
            end: Math.min(end - part.start, part.text.length)
          }))
          .filter(({ start, end }) => start < end)
        const words =
          marks.length > 0 ? <BotSearchMarkedText text={part.text} ranges={marks} /> : part.text
        return part.emoji ? (
          <BotEmojiImage
            key={part.start}
            bot={bot}
            emoji={part.emoji}
            fallback={words}
            className={marks.length > 0 ? MARK_CLASS : undefined}
          />
        ) : (
          <Fragment key={part.start}>{words}</Fragment>
        )
      })}
    </>
  )
}
