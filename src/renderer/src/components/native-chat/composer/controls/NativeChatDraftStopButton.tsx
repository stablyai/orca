import { Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

/** Stop, while a draft has put Send in Stop's place; the draft stays. */
export function NativeChatDraftStopButton({
  stopping,
  onStop
}: {
  stopping: boolean
  onStop: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = stopping
    ? t('components.native-chat.status.stopping', 'Stopping…')
    : t('components.native-chat.stop', 'Stop the agent')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="chat-ghost"
          size="icon-sm"
          className="pointer-coarse:size-11"
          aria-label={label}
          data-native-chat-draft-stop
          disabled={stopping}
          onClick={onStop}
        >
          <Square className="size-3.5 fill-current" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
