import { AudioLines, Mic, MicOff, SkipForward } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotVoiceCall } from './use-bot-voice-call'
import { useReplySpeech } from './reply-speech-player'

/** The live call's row above the composer: what the call is doing, with mute and skip. The call button ends it. */
export function NativeChatVoiceCallBar({ call }: { call: BotVoiceCall }): React.JSX.Element | null {
  const t = useTranslate()
  // The reply's own row can pause what the call is reading.
  const paused = useReplySpeech().status === 'paused'
  if (call.phase === 'off') {
    return null
  }
  const status =
    call.phase === 'speaking'
      ? paused
        ? t('components.native-chat.voiceCall.paused', 'Paused')
        : t('components.native-chat.voiceCall.speaking', 'Speaking…')
      : call.phase === 'waiting'
        ? t('components.native-chat.voiceCall.thinking', 'Thinking…')
        : call.muted
          ? t('components.native-chat.voiceCall.muted', 'Muted')
          : t('components.native-chat.voiceCall.listening', 'Listening…')
  return (
    <div
      role="group"
      aria-label={t('components.native-chat.voiceCall.label', 'Voice call')}
      className="mb-1.5 flex items-center gap-2 rounded-md border border-border bg-card px-2 py-1 text-xs text-card-foreground"
    >
      <AudioLines
        aria-hidden="true"
        className={cn(
          'size-4 shrink-0',
          call.muted ? 'text-muted-foreground' : 'text-primary',
          call.phase !== 'waiting' && !call.muted && 'animate-pulse'
        )}
      />
      <span aria-live="polite" className="min-w-0 flex-1 truncate">
        {status}
      </span>
      {call.phase === 'speaking' ? (
        <Button type="button" variant="ghost" size="xs" onClick={call.skipSpeaking}>
          <SkipForward className="size-3.5" />
          {t('components.native-chat.voiceCall.skip', 'Stop speaking')}
        </Button>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={
          call.muted
            ? t('components.native-chat.voiceCall.unmute', 'Unmute')
            : t('components.native-chat.voiceCall.mute', 'Mute')
        }
        aria-pressed={call.muted}
        onClick={call.toggleMute}
      >
        {call.muted ? <MicOff className="size-3.5" /> : <Mic className="size-3.5" />}
      </Button>
    </div>
  )
}
