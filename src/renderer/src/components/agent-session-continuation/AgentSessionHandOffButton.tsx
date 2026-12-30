import { MessageSquarePlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'

export function AgentSessionHandOffButton({
  inChat,
  disabled,
  onHandOff
}: {
  inChat: boolean
  disabled?: boolean
  onHandOff: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const visible = useAppStoreKeyWhen(
    inChat,
    'settings',
    (settings) => settings?.nativeChatHandOffButton === true,
    true
  )
  if (!visible) {
    return null
  }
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
