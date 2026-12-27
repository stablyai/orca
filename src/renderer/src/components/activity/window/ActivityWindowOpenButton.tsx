import React from 'react'
import { PictureInPicture2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

/** Opens Activity in its own window; absent in a browser client, which has no second window. */
export function ActivityWindowOpenButton(): React.JSX.Element | null {
  const t = useTranslate()
  const activityWindow = window.api.activityWindow
  if (!activityWindow) {
    return null
  }
  const label = t('activityInbox.openWindow', 'Open Activity in its own window')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={label}
          onClick={() => {
            void activityWindow.open().catch((error: unknown) => {
              console.error('[activity] could not open the Activity window', error)
            })
          }}
        >
          <PictureInPicture2 className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
