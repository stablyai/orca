import { useTranslate } from '@/i18n/use-translate'

/** A bot took its question back. Its reason goes in the event's body, as a status note does. */
export function BotItemWithdrewLine({ by }: { by: React.ReactNode }): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {by} {t('bots.items.activity.withdrew', 'withdrew the question')}
    </>
  )
}
