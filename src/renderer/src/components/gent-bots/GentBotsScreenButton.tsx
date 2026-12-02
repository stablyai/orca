import { Maximize2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { openGentBotsScreen } from './gent-bots-view'

/** Gent-only entry to the full-window Bots screen, in the sidebar's Bots header. */
export function GentBotsScreenButton(): React.JSX.Element {
  const label = 'Open Bots screen'
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="muted-field-icon"
          size="icon-xs"
          className="shrink-0"
          aria-label={label}
          onClick={openGentBotsScreen}
        >
          <Maximize2 className="size-3.5" strokeWidth={2.25} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
