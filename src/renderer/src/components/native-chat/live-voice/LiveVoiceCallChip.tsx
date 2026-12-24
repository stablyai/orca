import { useSyncExternalStore } from 'react'
import { AudioLines } from 'lucide-react'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '@/components/status-bar/composition/status-bar-context-menu-policy'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  liveVoiceSession,
  stopVoiceSession,
  subscribeVoiceSession
} from '@/runtime/native-chat/live-voice/native-chat-live-voice-session'

/** Shows a running call wherever the user is, with its End; `floating` when the status bar is off. */
export function LiveVoiceCallChip({
  floating = false
}: {
  floating?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const phase = useSyncExternalStore(
    subscribeVoiceSession,
    () => liveVoiceSession()?.state.phase ?? null
  )
  if (!phase) {
    return null
  }
  return (
    <div
      {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
      className={
        floating
          ? 'fixed right-4 bottom-2 z-50 flex items-center gap-2 rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-floating'
          : 'flex shrink-0 items-center gap-1.5'
      }
    >
      <span role="status" className="flex items-center gap-1 text-foreground">
        <AudioLines className="size-3" />
        {/* The narrowest zoomed window has no room for the words beside End. */}
        <span className="max-[480px]:sr-only">
          {phase === 'live'
            ? t('components.native-chat.liveVoice.live', 'Microphone live')
            : t('components.native-chat.liveVoice.connecting', 'Connecting…')}
        </span>
      </span>
      <Button type="button" variant="outline" size="xs-compact" onClick={() => stopVoiceSession()}>
        {t('components.native-chat.liveVoice.stop', 'End voice')}
      </Button>
    </div>
  )
}
