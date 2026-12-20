import { useContext } from 'react'
import { Mic, MicOff, Phone, PhoneOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatComposerTabStrip } from '../composer/controls/NativeChatComposerTabStrip'
import { NativeChatVoiceCallContext } from './native-chat-voice-call-context'
import type { NativeChatVoiceCall } from './use-native-chat-voice-call'

/** The live call's row on the composer's top edge: what the call is doing, Mute and Hang up. */
export function NativeChatVoiceCallBar(): React.JSX.Element | null {
  const call = useContext(NativeChatVoiceCallContext)
  return call?.phase ? <NativeChatVoiceCallRow call={call} /> : null
}

export function NativeChatVoiceCallRow({
  call
}: {
  call: Pick<NativeChatVoiceCall, 'phase' | 'heard' | 'muted' | 'canMute' | 'hangUp' | 'toggleMute'>
}): React.JSX.Element {
  const t = useTranslate()
  const status = call.muted
    ? t('components.native-chat.voiceCall.muted', 'Muted')
    : call.phase === 'listening'
      ? t('components.native-chat.voiceCall.listening', 'Listening')
      : call.phase === 'thinking'
        ? t('components.native-chat.voiceCall.thinking', 'Thinking')
        : call.phase === 'speaking'
          ? t('components.native-chat.voiceCall.speaking', 'Speaking')
          : t('components.native-chat.voiceCall.connecting', 'Connecting')
  const muteLabel = call.muted
    ? t('components.native-chat.voiceCall.unmute', 'Unmute')
    : t('components.native-chat.voiceCall.mute', 'Mute')
  const hangUpLabel = t('components.native-chat.voiceCall.hangUp', 'Hang up')
  const showHeard = call.phase === 'listening' && !call.muted && call.heard !== ''
  return (
    <NativeChatComposerTabStrip layout="row" data-native-chat-voice-call="">
      <span className="flex min-w-0 flex-1 items-center gap-2 self-center" aria-live="polite">
        <Phone
          className={
            call.phase === 'listening' && !call.muted
              ? 'size-3.5 shrink-0 text-foreground motion-safe:animate-pulse'
              : 'size-3.5 shrink-0'
          }
        />
        <span className="shrink-0 font-medium text-foreground">{status}</span>
        {showHeard ? <span className="min-w-0 truncate">{call.heard}</span> : null}
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant={call.muted ? 'secondary' : 'ghost'}
            size="icon-xs"
            aria-label={muteLabel}
            aria-pressed={call.muted}
            disabled={!call.canMute}
            onClick={call.toggleMute}
          >
            {call.muted ? <MicOff className="size-3.5" /> : <Mic className="size-3.5" />}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {muteLabel}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="destructive"
            size="icon-xs"
            aria-label={hangUpLabel}
            onClick={call.hangUp}
          >
            <PhoneOff className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {hangUpLabel}
        </TooltipContent>
      </Tooltip>
    </NativeChatComposerTabStrip>
  )
}
