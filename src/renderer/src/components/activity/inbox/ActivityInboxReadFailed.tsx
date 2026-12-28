import React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

/** A read that failed says so and offers to try again, never an empty list. */
export function ActivityInboxReadFailed({
  text,
  onRetry
}: {
  text: string
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div role="alert" className="flex flex-col items-center gap-2 px-6 py-3 text-center">
      <span className="text-xs text-muted-foreground">{text}</span>
      <Button type="button" size="xs" variant="outline" onClick={onRetry}>
        {t('activityInbox.retry', 'Try again')}
      </Button>
    </div>
  )
}
