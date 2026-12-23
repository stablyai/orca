import { Pause, Play, Square, Volume2 } from 'lucide-react'
import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { voiceCallSpokenText } from '../../../../../shared/speech/voice-call/voice-call-spoken-text'
import {
  pauseReplySpeech,
  playReplySpeech,
  resumeReplySpeech,
  stopReplySpeech,
  useReplySpeech
} from './reply-speech-player'
import { readReplySpeechVoice, useSpeechVoices } from './voice-call-speech-playback'

// The same look as Copy beside it.
const ROW_ACTION_CLASS =
  'flex size-6 shrink-0 items-center justify-center rounded-md text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

function RowAction({
  label,
  onClick,
  active = false,
  children
}: {
  label: string
  onClick: () => void
  active?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn(ROW_ACTION_CLASS, active && 'text-chat-foreground')}
    >
      {children}
    </button>
  )
}

/** A reply's read-aloud controls: Read aloud, or Pause/Resume and Stop while this reply is being read (by these controls or a voice call). */
export function NativeChatReadAloudControls({
  messageId,
  markdown
}: {
  messageId: string
  /** The reply without its directive lines (::orca-visual and the like), which mean nothing spoken. */
  markdown: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const speech = useReplySpeech()
  const hasVoices = useSpeechVoices().length > 0
  const spoken = useMemo(() => voiceCallSpokenText(markdown), [markdown])
  if (!hasVoices || !spoken) {
    return null
  }
  const mine = speech.key === messageId ? speech.status : 'idle'
  if (mine === 'idle') {
    return (
      <RowAction
        label={t('components.native-chat.readAloud.play', 'Read aloud')}
        onClick={() => {
          const { voice, rate } = readReplySpeechVoice()
          void playReplySpeech(messageId, spoken, voice, rate)
        }}
      >
        <Volume2 className="size-3.5" />
      </RowAction>
    )
  }
  return (
    <>
      {mine === 'speaking' ? (
        <RowAction
          active
          label={t('components.native-chat.readAloud.pause', 'Pause reading')}
          onClick={pauseReplySpeech}
        >
          <Pause className="size-3.5" />
        </RowAction>
      ) : (
        <RowAction
          active
          label={t('components.native-chat.readAloud.resume', 'Resume reading')}
          onClick={resumeReplySpeech}
        >
          <Play className="size-3.5" />
        </RowAction>
      )}
      <RowAction
        label={t('components.native-chat.readAloud.stop', 'Stop reading')}
        onClick={() => stopReplySpeech(messageId)}
      >
        <Square className="size-3 fill-current" />
      </RowAction>
    </>
  )
}
