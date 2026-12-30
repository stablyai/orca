import { useContext, type MouseEvent } from 'react'
import { Square, Volume2 } from 'lucide-react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { isTerminalTabPresent } from '@/store/terminals/retirement/terminal-tab-retirement'
import { NATIVE_CHAT_STREAMING_ID } from '#shared/native-chat/transcript/streaming/native-chat-streaming'
import {
  isNativeChatViewTabOpenAnywhere,
  NativeChatViewTabContext
} from '../pane/ownership/native-chat-view-memory'
import { toggleNativeChatReplySpeech, useNativeChatReplySpeech } from './native-chat-reply-speech'

export function NativeChatSpeakReplyButton({
  messageId,
  markdown
}: {
  messageId: string
  markdown: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const viewTab = useContext(NativeChatViewTabContext)
  const unavailable = useNativeChatReplySpeech((state) => state.unavailable)
  const phase = useNativeChatReplySpeech(({ reading }) =>
    reading?.messageId === messageId ? reading.phase : null
  )
  // A stopped agent's live preview gives way to the transcript's reply, whose id would not match the reading.
  if (messageId === NATIVE_CHAT_STREAMING_ID) {
    return null
  }
  // A paired web client plays no audio from its host.
  if (unavailable || isWebClientLocation() || !window.api.speech?.readAloud) {
    return null
  }
  const label = phase
    ? t('components.native-chat.readAloud.stop', 'Stop reading')
    : t('components.native-chat.readAloud.start', 'Read aloud')

  const toggle = (event: MouseEvent<HTMLElement>): void => {
    // Only chats over a terminal have no view tab; the reading ends with their terminal tab.
    const terminalTabId =
      event.currentTarget.closest<HTMLElement>('[data-terminal-tab-id]')?.dataset.terminalTabId
    void toggleNativeChatReplySpeech(messageId, markdown, {
      tabId: viewTab?.tabId,
      isOpen: (state) =>
        viewTab
          ? isNativeChatViewTabOpenAnywhere(viewTab)
          : !terminalTabId || isTerminalTabPresent(state, terminalTabId)
    })
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild aria-describedby={undefined}>
        <button
          type="button"
          onClick={toggle}
          aria-label={label}
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-chat-hint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {phase === 'preparing' ? (
            <LoadingSpinner className="size-3.5" />
          ) : phase === 'speaking' ? (
            <Square className="size-3.5" />
          ) : (
            <Volume2 className="size-3.5" />
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
