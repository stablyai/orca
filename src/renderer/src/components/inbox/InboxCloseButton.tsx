import { X, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

/** A card's action at its top right: a question's close cross. */
export function InboxCloseButton({
  label,
  disabled,
  onClose,
  icon: Icon = X
}: {
  label: string
  disabled: boolean
  onClose: () => void
  icon?: LucideIcon
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          className="-my-0.5 -mr-1.5 shrink-0"
          aria-label={label}
          disabled={disabled}
          onClick={onClose}
        >
          <Icon className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="end">
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
