import { useId, type ReactNode, type RefObject } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatLiveVoiceIssue } from '@/runtime/native-chat/live-voice/native-chat-live-voice-call'
import type { VoiceCallState } from '@/runtime/native-chat/live-voice/native-chat-live-voice-session'
import {
  voiceDraftText,
  type LiveVoiceTranscript,
  type VoiceTaskStatus
} from '../../../../../shared/agent-session/live-voice'

function describeIssue(
  t: ReturnType<typeof useTranslate>,
  issue: NativeChatLiveVoiceIssue
): string {
  switch (issue.kind) {
    case 'model':
      return t(
        'components.native-chat.liveVoice.wrongModel',
        'Voice stopped because the server returned a different model.'
      )
    case 'microphone-permission':
      return t(
        'components.native-chat.liveVoice.microphonePermission',
        'Allow microphone access in macOS Privacy & Security, then try again.'
      )
    case 'microphone':
      return t(
        'components.native-chat.liveVoice.microphoneError',
        'Could not open the microphone. Check your input device and try again.'
      )
    case 'playback':
      return t(
        'components.native-chat.liveVoice.playbackError',
        'Could not play the voice response. Try reconnecting.'
      )
    case 'connection':
      return t(
        'components.native-chat.liveVoice.connectionError',
        'The voice connection closed. Try reconnecting.'
      )
    case 'unavailable':
      return t(
        'components.native-chat.liveVoice.unavailable',
        'Voice conversation is unavailable on this host.'
      )
    case 'host':
      return issue.message
  }
}

/** What the voice popover shows for one state of a call. */
export function NativeChatLiveVoicePanel({
  titleId,
  state,
  transcripts,
  task,
  camera,
  canDraft,
  endButton,
  start,
  stop,
  cancelTask,
  addToDraft,
  openChat
}: {
  titleId: string
  state: VoiceCallState
  transcripts: LiveVoiceTranscript[]
  task?: VoiceTaskStatus
  camera?: ReactNode
  canDraft: boolean
  endButton?: RefObject<HTMLButtonElement | null>
  start: () => void
  stop: () => void
  cancelTask: (id: string) => void
  addToDraft: (turn: LiveVoiceTranscript) => void
  /** Set when the call runs in another chat than this one. */
  openChat?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const disclosureId = useId()
  const connecting = state.phase === 'connecting'
  const active = connecting || state.phase === 'live'
  const startLabel =
    state.phase === 'failed'
      ? t('components.native-chat.liveVoice.reconnect', 'Reconnect')
      : t('components.native-chat.liveVoice.start', 'Start voice')
  return (
    <div className="scrollbar-sleek flex min-h-0 flex-col overflow-y-auto p-3">
      <h2 id={titleId} className="text-sm font-medium">
        {t('components.native-chat.liveVoice.label', 'Voice conversation')}
      </h2>
      <p id={disclosureId} className="mt-1 text-xs text-muted-foreground">
        {t(
          'components.native-chat.liveVoice.disclosure',
          'Starting voice sends microphone audio and recent messages from the voice chat to OpenAI through Codex. Codex does what you ask with its own tools.'
        )}
      </p>
      <div className="mt-3 flex min-h-6 items-center justify-between gap-2">
        {state.phase !== 'failed' && (
          <span role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {connecting && <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />}
            {connecting
              ? t('components.native-chat.liveVoice.connecting', 'Connecting…')
              : state.phase === 'live'
                ? t('components.native-chat.liveVoice.live', 'Microphone live')
                : state.phase === 'ended'
                  ? t('components.native-chat.liveVoice.ended', 'Voice ended')
                  : null}
          </span>
        )}
        {active ? (
          <Button ref={endButton} type="button" variant="outline" size="xs" onClick={stop}>
            {connecting
              ? t('components.native-chat.liveVoice.cancel', 'Cancel')
              : t('components.native-chat.liveVoice.stop', 'End voice')}
          </Button>
        ) : (
          <Button
            type="button"
            size="xs"
            className="ml-auto"
            aria-describedby={disclosureId}
            onClick={start}
          >
            {startLabel}
          </Button>
        )}
      </div>
      {state.phase === 'live' && (
        <div className="mt-2 space-y-1 text-xs">
          <p role="status" className="break-words">
            {task?.phase === 'attention'
              ? t(
                  'components.native-chat.liveVoice.attention',
                  'Codex needs your answer in the voice chat'
                )
              : task
                ? t('components.native-chat.liveVoice.working', 'Codex is working…')
                : t(
                    'components.native-chat.liveVoice.ask',
                    'Just say what you need. Codex does it in the voice chat, with that chat’s permissions.'
                  )}
          </p>
          {task && (
            <Button type="button" variant="outline" size="xs" onClick={() => cancelTask(task.id)}>
              {t('components.native-chat.liveVoice.cancelTask', 'Cancel task')}
            </Button>
          )}
        </div>
      )}
      {openChat && (
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="mt-2 self-start"
          onClick={openChat}
        >
          {t('components.native-chat.liveVoice.openChat', 'Open voice chat')}
        </Button>
      )}
      {camera}
      {state.phase === 'failed' && (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {describeIssue(t, state.issue)}
        </p>
      )}
      {transcripts.length > 0 && (
        <ol className="scrollbar-sleek mt-3 min-h-0 max-h-52 overflow-y-auto border-t border-border">
          {transcripts.toReversed().map((turn, index) => (
            <li
              key={transcripts.length - index}
              className="min-w-0 space-y-0.5 border-b border-border py-2 last:border-b-0"
            >
              <div className="flex min-h-6 items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  {turn.role === 'user'
                    ? t('components.native-chat.liveVoice.you', 'You')
                    : t('components.native-chat.liveVoice.assistant', 'Assistant')}
                </span>
                {voiceDraftText(turn) && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={!canDraft}
                    onClick={() => addToDraft(turn)}
                  >
                    {t('components.native-chat.liveVoice.addToDraft', 'Add to draft')}
                  </Button>
                )}
              </div>
              <p className="whitespace-pre-wrap wrap-anywhere text-sm">{turn.text}</p>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
