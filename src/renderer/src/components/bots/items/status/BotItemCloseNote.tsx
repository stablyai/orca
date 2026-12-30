import { useTranslate } from '@/i18n/use-translate'
import type { BotItem } from '#shared/bots/items/bot-items'
import { BotItemMarkdown } from '../BotItemMarkdown'

/** A done or canceled item's closing note, above its fields. */
export function BotItemCloseNote({ item }: { item: BotItem }): React.JSX.Element | null {
  const t = useTranslate()
  if (!item.closeNote || (item.status !== 'canceled' && item.status !== 'done')) {
    return null
  }
  return (
    <div className="rounded-md bg-muted px-2.5 py-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
      <span className="font-medium">
        {item.status === 'canceled'
          ? t('bots.items.view.canceledNote', 'Canceled:')
          : t('bots.items.view.doneNote', 'Done:')}
      </span>
      <BotItemMarkdown
        text={item.closeNote}
        className="mt-0.5 text-xs leading-[18px] text-foreground"
      />
    </div>
  )
}
