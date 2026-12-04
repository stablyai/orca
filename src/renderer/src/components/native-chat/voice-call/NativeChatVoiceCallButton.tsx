import { AudioLines } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { BotVoiceCall } from './use-bot-voice-call'

/** Starts a voice call with the bot; shown beside dictation while no call is on. */
export function NativeChatVoiceCallButton({
  call,
  disabled
}: {
  call: BotVoiceCall
  disabled: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (call.phase !== 'off') {
    return null
  }
  const label = t('components.native-chat.voiceCall.start', 'Start voice call')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          disabled={disabled}
          onClick={call.start}
          className="pointer-coarse:size-11"
        >
          <AudioLines className="size-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
