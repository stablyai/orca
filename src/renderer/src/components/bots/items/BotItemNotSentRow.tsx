import { useTranslate } from '@/i18n/use-translate'

/** A comment the host didn't take, with Retry and Discard. */
export function BotItemNotSentRow({
  retry,
  discard
}: {
  retry: () => void
  discard: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
      <span>{t('bots.items.activity.notSent', 'Not sent.')}</span>
      <button type="button" className="font-medium text-foreground hover:underline" onClick={retry}>
        {t('bots.items.activity.retry', 'Retry')}
      </button>
      <button type="button" className="hover:underline" onClick={discard}>
        {t('bots.items.activity.discard', 'Discard')}
      </button>
    </div>
  )
}
