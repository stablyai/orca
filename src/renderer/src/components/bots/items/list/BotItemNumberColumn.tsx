import { formatBotItemNumber } from '../../../../../../shared/bots/items/bot-items'
import type { BotSearchRange } from '../../../../../../shared/bots/sidebar/bot-sidebar-search'
import { BotSearchMarkedText } from '../../sidebar/rows/BotSearchResultRow'

/** An item's muted `#35` before a row's title, as wide as the Items list's widest number (`--bot-item-number-chars`). */
export function BotItemNumberColumn({
  number,
  ranges
}: {
  number: number
  ranges?: readonly BotSearchRange[]
}): React.JSX.Element {
  const formatted = formatBotItemNumber(number)
  return (
    <span className="min-w-[calc(var(--bot-item-number-chars,3)*1ch+0.375rem)] shrink-0 pr-1.5 text-[13px] leading-5 tabular-nums text-muted-foreground">
      {ranges && ranges.length > 0 ? (
        <BotSearchMarkedText text={formatted} ranges={ranges} />
      ) : (
        formatted
      )}
    </span>
  )
}
