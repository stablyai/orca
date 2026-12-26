import React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function ActivityThreadListEmpty({
  onShowRead,
  scrollContainerRef
}: {
  /** Offered when Unreads is hiding read threads. */
  onShowRead?: () => void
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col items-center gap-1.5 px-3 py-8 text-center text-xs text-muted-foreground">
      {t(
        'auto.components.activity.ActivityPrototypePage.7cd632006b',
        'No agent activity matches these filters.'
      )}
      {onShowRead ? (
        <Button
          type="button"
          variant="link"
          size="inlineText"
          onClick={() => {
            onShowRead()
            // This button unmounts once rows show: keep focus in the list.
            scrollContainerRef.current?.focus({ preventScroll: true })
          }}
        >
          {t('activityInbox.showRead', 'Show read activity')}
        </Button>
      ) : null}
    </div>
  )
}
