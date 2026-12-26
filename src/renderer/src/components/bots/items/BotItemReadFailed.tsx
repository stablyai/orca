// Part of one item that couldn't be read: says so where that part would be, with Retry.
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { BOT_ITEM_GUTTER } from './bot-item-gutter'
import { useBotItemOffline } from './bot-item-offline-context'

export function BotItemReadFailed({
  part,
  onRetry
}: {
  part: 'item' | 'activity' | 'earlier'
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotItemOffline()
  return (
    <div
      role="alert"
      className={cn(
        'items-center gap-2 text-xs text-muted-foreground',
        // Inline like the Show earlier button it stands in for, so the rows below don't move.
        part === 'earlier' ? 'inline-flex w-full' : 'flex py-1.5',
        part === 'item' && BOT_ITEM_GUTTER
      )}
    >
      <span className="min-w-0 flex-1">
        {part === 'item'
          ? t('bots.items.view.readFailed', "Couldn't read this item.")
          : part === 'activity'
            ? t('bots.items.view.activityFailed', "Couldn't read.")
            : t('bots.items.view.earlierFailed', "Couldn't show earlier.")}
      </span>
      <Button variant="outline" size="xs" disabled={offline} onClick={onRetry}>
        {t('bots.items.retry', 'Retry')}
      </Button>
    </div>
  )
}
