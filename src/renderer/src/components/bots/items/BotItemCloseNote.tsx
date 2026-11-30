import type { BotItem } from '../../../../../shared/bots/bot-items'

/** A done or canceled item's closing note, under its "Closing note" label. */
export function BotItemCloseNote({ item }: { item: BotItem }): React.JSX.Element | null {
  if (!item.closeNote) {
    return null
  }
  return (
    <p className="text-[13px] leading-[19px] text-foreground [overflow-wrap:anywhere]">
      {item.closeNote}
    </p>
  )
}
