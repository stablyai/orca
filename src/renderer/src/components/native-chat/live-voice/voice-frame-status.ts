import type { useTranslate } from '@/i18n/use-translate'
import type { FrameView } from '../../../../../shared/agent-session/live-voice-frame'

export function voiceFrameStatus(
  t: ReturnType<typeof useTranslate>,
  phase: FrameView['phase']
): string | null {
  switch (phase) {
    case 'sending':
      return t('components.native-chat.liveVoice.frame.sending', 'Sending frame…')
    case 'sent':
      return t('components.native-chat.liveVoice.frame.shared', 'Photo sent to Codex')
    case 'stopped':
      return t(
        'components.native-chat.liveVoice.frame.stopped',
        'Stopped. The image may already have been received.'
      )
    case 'idle':
    case 'failed':
      return null
  }
}
