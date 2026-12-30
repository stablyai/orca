import { useState } from 'react'
import { Info } from 'lucide-react'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'

/** The info icon after a setting's name; its explanation shows on hover, focus, click or tap. */
export function SettingInfoButton({
  label,
  text
}: {
  label: string
  text: string
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          className="shrink-0"
          onClick={(event) => {
            // A press closes a tooltip by default, and a tap has no hover to open it.
            event.preventDefault()
            setOpen(true)
          }}
        >
          <Info className="size-3.5 text-muted-foreground" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} className="max-w-xs">
        {text}
      </TooltipContent>
    </Tooltip>
  )
}
