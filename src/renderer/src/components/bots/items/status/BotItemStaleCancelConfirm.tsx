// Inline confirmation card for canceling every item in the Stale group.
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function BotItemStaleCancelConfirm({
  count,
  reason,
  onKeep,
  onConfirm
}: {
  count: number
  reason: string
  onKeep: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mx-1 my-1 flex flex-col gap-2 rounded-md border border-border bg-popover p-2.5 text-xs">
      <span className="font-medium text-foreground">
        {t('bots.items.stale.confirm', 'Cancel {{count}} stale items?', {
          count,
          defaultValue_one: 'Cancel {{count}} stale item?'
        })}
      </span>
      <span className="text-muted-foreground">
        {t(
          'bots.items.stale.confirmWhy',
          'Reason sent to the bot: “{{reason}}” Nothing is deleted.',
          { reason }
        )}
      </span>
      <span className="flex justify-end gap-1">
        <Button variant="ghost" size="xs" onClick={onKeep}>
          {t('bots.items.cancel.keep', 'Keep')}
        </Button>
        <Button size="xs" onClick={onConfirm}>
          {t('bots.items.cancel.confirmMany', 'Cancel {{count}}', { count })}
        </Button>
      </span>
    </div>
  )
}
