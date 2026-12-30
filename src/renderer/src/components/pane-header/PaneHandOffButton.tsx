import { MessageSquarePlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { track } from '@/diagnostics/telemetry/telemetry'
import { useTranslate } from '@/i18n/use-translate'
import type { PaneHeaderSurface } from './PaneHeaderButtons'

export function PaneHandOffButton({
  surface,
  disabled,
  onHandOff
}: {
  surface: PaneHeaderSurface
  disabled?: boolean
  onHandOff: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('components.agentSessionContinuation.handOffToAnotherAgent', 'Hand Off to Agent')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="pane-title"
          size="icon-xs"
          aria-label={label}
          disabled={disabled}
          onClick={(event) => {
            event.stopPropagation()
            track('pane_header_hand_off_clicked', { surface })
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
