import React from 'react'
import { PictureInPicture2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { setActivityWindowOpen, useActivityWindowOpen } from './ActivityWindowHost'

/** Opens and closes the separate Activity window from the inbox header. */
export function ActivityWindowToggle(): React.JSX.Element {
  const t = useTranslate()
  const open = useActivityWindowOpen()
  const label = open
    ? t('activityInbox.closeWindow', 'Close Activity window')
    : t('activityInbox.openWindow', 'Open Activity in a window')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={open ? 'muted-field-icon' : 'ghost-muted'}
          size="icon-xs"
          aria-label={label}
          aria-pressed={open}
          onClick={() => setActivityWindowOpen(!open)}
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
