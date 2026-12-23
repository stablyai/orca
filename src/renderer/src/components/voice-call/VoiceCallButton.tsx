import { useState } from 'react'
import { Phone } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { VoiceCallTarget } from '../../../../shared/voice-call/voice-call-types'
import { startOutboundVoiceCall } from '@/lib/voice-call/voice-call-client'
import { voiceCallSessionActions } from '@/lib/voice-call/voice-call-session'

/** Pane-header call action: rings the selected chat and opens the native call dock. */
export function VoiceCallButton({ target }: { target: VoiceCallTarget }): React.JSX.Element | null {
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  if (isWebClientLocation()) {
    return null
  }
  const label = t('components.voiceCall.startCall', 'Voice call')
  const start = async (): Promise<void> => {
    if (pending) {
      return
    }
    setPending(true)
    try {
      const { call } = await startOutboundVoiceCall(target)
      voiceCallSessionActions.openCall(call)
    } catch (error) {
      toast.error(t('components.voiceCall.startFailed', 'Could not start the voice call'), {
        description: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setPending(false)
    }
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="pane-title"
          size="icon-xs"
          disabled={pending}
          aria-label={label}
          onClick={(event) => {
            event.stopPropagation()
            void start()
          }}
        >
          <Phone className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
