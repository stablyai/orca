import { AudioLines } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { liveCallControls, useLiveCall } from '../../../live/live-call-store'

/** The composer's waveform: one click starts a call with this chat, another ends it. */
export function NativeChatCallButton({
  scopeKey,
  disabled
}: {
  scopeKey: string
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const live = useLiveCall((state) => state.phase !== 'idle' && state.scopeKey === scopeKey)
  const label = live
    ? t('components.native-chat.composer.endCall', 'End call')
    : t('components.native-chat.composer.startCall', 'Start a call')
  const toggle = (): void => {
    const controls = liveCallControls()
    // A call running in another chat ends first; its unsent words stay in that chat's box.
    controls?.end()
    if (!live) {
      controls?.start(scopeKey)
    }
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={live ? 'secondary' : 'ghost'}
          size="icon-sm"
          aria-label={label}
          aria-pressed={live}
          disabled={!live && disabled}
          onClick={toggle}
          className="pointer-coarse:size-11"
        >
          <AudioLines
            className={cn('size-4', live && 'animate-pulse motion-reduce:animate-none')}
          />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
