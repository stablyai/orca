import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

/** The + button where it opens a menu; one more press closes it. */
export function StartPageAddButton({
  label,
  open,
  onClick
}: {
  label: string
  open: boolean
  onClick: () => void
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="chat-ghost"
          size="icon-sm"
          data-start-page-add=""
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={onClick}
          className="aria-expanded:bg-accent aria-expanded:text-accent-foreground pointer-coarse:size-11"
        >
          <Plus className="size-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
