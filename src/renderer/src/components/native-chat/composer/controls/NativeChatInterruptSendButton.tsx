import { FastForward } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { NativeChatPendingIcon } from '@/components/native-chat/queue/NativeChatPendingIcon'
import { useTranslate } from '@/i18n/use-translate'

/** Interrupt & send: beside the composer's Send, and beside a queued card's Steer. */
export function NativeChatInterruptSendButton({
  queued = false,
  disabled = false,
  pending = false,
  onPress
}: {
  queued?: boolean
  disabled?: boolean
  pending?: boolean
  onPress: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('components.native-chat.queuedMessages.interrupt', 'Interrupt & send')
  const size = queued ? 'size-3.5' : 'size-4'
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={queued ? 'ghost' : 'chat-ghost'}
          size={queued ? 'xs' : 'sm'}
          className={queued ? 'min-h-[24px] min-w-[24px]' : 'pointer-coarse:h-11'}
          aria-label={label}
          aria-busy={pending || undefined}
          data-native-chat-interrupt-send
          disabled={disabled}
          onClick={(event) => {
            // A double-click's second press would send the next draft too.
            if (event.detail <= 1) {
              onPress()
            }
          }}
        >
          <NativeChatPendingIcon pending={pending} className={size}>
            <FastForward className={size} />
          </NativeChatPendingIcon>
          {queued ? (
            <span className="@max-[400px]:sr-only">{label}</span>
          ) : (
            // The toolbar hides labels when it runs out of room.
            <span data-composer-label>{label}</span>
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {t(
          'components.native-chat.queuedMessages.interruptHint',
          "Stop the agent's current turn and send this message now"
        )}
      </TooltipContent>
    </Tooltip>
  )
}
