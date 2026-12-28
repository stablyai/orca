import { useContext } from 'react'
import { Square, Volume2 } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  readAloudSupported,
  startReadingAloud,
  stopReadingAloud,
  useReadingAloud
} from '@/lib/speech/read-aloud-player'
import { agentReplySpeechText } from '#shared/speech/read-aloud/agent-reply-speech-text'
import { NativeChatReadAloudSourceContext } from './native-chat-read-aloud-source'

/** Reads one agent reply aloud with the system voice; pressing it again stops. */
export function NativeChatReadAloudButton({
  sourceId,
  markdown,
  className
}: {
  sourceId: string
  markdown: string
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const reading = useReadingAloud(sourceId)
  const source = useContext(NativeChatReadAloudSourceContext)
  if (!readAloudSupported()) {
    return null
  }
  const label = reading
    ? t('components.native-chat.readAloud.stop', 'Stop reading')
    : t('components.native-chat.readAloud.start', 'Read aloud')
  return (
    <button
      type="button"
      onClick={() => {
        if (reading) {
          stopReadingAloud()
          return
        }
        startReadingAloud(
          sourceId,
          agentReplySpeechText(
            markdown,
            t('components.native-chat.readAloud.codeBlock', 'Code block.')
          ),
          { source }
        )
      }}
      aria-label={label}
      aria-pressed={reading}
      title={label}
      className={cn(
        'flex size-6 shrink-0 items-center justify-center rounded-md text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        className,
        // After className, so a caller's tone never hides the reading state.
        reading && 'text-foreground'
      )}
    >
      {reading ? <Square className="size-3" /> : <Volume2 className="size-3.5" />}
    </button>
  )
}
