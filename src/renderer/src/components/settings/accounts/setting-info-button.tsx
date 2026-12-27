import { Info } from 'lucide-react'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'

/** The info icon after a setting's name; its explanation shows on hover or focus. */
export function SettingInfoButton({
  label,
  text
}: {
  label: string
  text: string
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={label} className="shrink-0">
          <Info className="size-3.5 text-muted-foreground" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} className="max-w-xs">
        {text}
      </TooltipContent>
    </Tooltip>
  )
}
