import React from 'react'
import { splitBotSearchText, type BotSearchRange } from '../../../../shared/bots/bot-sidebar-search'

export function BotSearchMarked({
  text,
  ranges
}: {
  text: string
  ranges?: readonly BotSearchRange[]
}): React.ReactNode {
  if (!ranges?.length) {
    return text
  }
  return splitBotSearchText(text, ranges).map((part, index) =>
    part.marked ? (
      <mark
        key={index}
        className="rounded-[2px] bg-search-match/45 text-foreground dark:bg-search-match/25"
      >
        {part.text}
      </mark>
    ) : (
      <React.Fragment key={index}>{part.text}</React.Fragment>
    )
  )
}
