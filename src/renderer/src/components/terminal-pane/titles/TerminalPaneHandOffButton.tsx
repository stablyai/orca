import { MessageSquarePlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

/** Hands the pane's agent session off to another agent. */
export function TerminalPaneHandOffButton({
  onHandOff
}: {
  onHandOff: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('components.agentSessionContinuation.handOffToAnotherAgent', 'Hand off to agent')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="pane-title"
          size="icon-xs"
          aria-label={label}
          onClick={(event) => {
            event.stopPropagation()
            onHandOff()
          }}
        >
          <MessageSquarePlus className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
