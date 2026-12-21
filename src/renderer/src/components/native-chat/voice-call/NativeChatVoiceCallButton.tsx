import { useContext } from 'react'
import { Phone, PhoneOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatVoiceCallContext } from './native-chat-voice-call-context'

/** The composer's Call control, beside the mic; absent in chats that cannot take a call. */
export function NativeChatVoiceCallButton(): React.JSX.Element | null {
  const t = useTranslate()
  const call = useContext(NativeChatVoiceCallContext)
  if (!call) {
    return null
  }
  const live = call.phase !== null
  const unavailable = !live && !call.available
  const label = live
    ? t('components.native-chat.voiceCall.hangUp', 'Hang up')
    : unavailable
      ? t('components.native-chat.voiceCall.unavailable', 'Turn on voice in Settings to call')
      : t('components.native-chat.voiceCall.start', 'Start a voice call')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* A disabled button gets no pointer events, so the wrapper carries the hover. */}
        <span className="inline-flex">
          <Button
            type="button"
            variant={live ? 'secondary' : 'ghost'}
            size="icon-sm"
            aria-label={label}
            disabled={unavailable}
            onClick={() => (live ? call.hangUp() : call.start())}
            className="pointer-coarse:size-11"
          >
            {live ? <PhoneOff className="size-4" /> : <Phone className="size-4" />}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
