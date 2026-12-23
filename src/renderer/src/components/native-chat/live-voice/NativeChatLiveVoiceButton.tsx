import { NativeChatLiveVoicePanel } from './NativeChatLiveVoicePanel'
import { VoiceCamera } from './VoiceCamera'
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject
} from 'react'
import { AudioLines } from 'lucide-react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { openDesktopStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import {
  maybeSharedBotHost,
  subscribeSharedBotHosts
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { answersAsTeammateDevice } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import {
  activeVoiceCall,
  holdVoicePanel,
  startVoiceSession,
  stopVoiceSession,
  subscribeVoiceSession,
  voiceSessionOf,
  type VoiceCallState
} from '@/runtime/native-chat/live-voice/native-chat-live-voice-session'
import {
  voiceDraftText,
  type LiveVoiceTranscript
} from '../../../../../shared/agent-session/live-voice'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatComposerHandle } from '../composer/native-chat-composer-types'

type VoiceButtonProps = {
  target: RuntimeClientTarget
  sessionId: string
  composerRef: RefObject<NativeChatComposerHandle | null>
  canDraft: boolean
  worktreeId: string
}

export function NativeChatLiveVoiceButton(props: VoiceButtonProps): React.JSX.Element | null {
  if (
    isPairedWebClientWindow() ||
    window.api?.platform?.get?.()?.platform !== 'darwin' ||
    typeof RTCPeerConnection !== 'function' ||
    !navigator.mediaDevices?.getUserMedia
  ) {
    return null
  }
  return <NativeChatLiveVoiceHostGate {...props} />
}

function NativeChatLiveVoiceHostGate(props: VoiceButtonProps): React.JSX.Element | null {
  const { target } = props
  const shared = useSyncExternalStore(
    subscribeSharedBotHosts,
    () =>
      target.kind === 'environment' &&
      (answersAsTeammateDevice(target) || maybeSharedBotHost(target.environmentId))
  )
  return shared ? null : (
    <NativeChatLiveVoicePopover key={JSON.stringify([target, props.sessionId])} {...props} />
  )
}

const IDLE: VoiceCallState = { phase: 'idle' }

function isActive({ phase }: VoiceCallState): boolean {
  return phase === 'live' || phase === 'connecting'
}

function NativeChatLiveVoicePopover({
  target,
  sessionId,
  composerRef,
  canDraft,
  worktreeId
}: VoiceButtonProps): React.JSX.Element {
  const t = useTranslate()
  const titleId = useId()
  const session = useSyncExternalStore(subscribeVoiceSession, () =>
    voiceSessionOf(target, sessionId)
  )
  const { state = IDLE, transcripts = [], task, frame, chatSessionId } = session ?? {}
  // Arriving from the call's other chat shows the call that came along.
  const [open, setOpen] = useState(() => isActive(state))
  const endButton = useRef<HTMLButtonElement>(null)
  const drafting = useRef(false)

  useLayoutEffect(() => holdVoicePanel(target, sessionId), [target, sessionId])

  const addToDraft = (turn: LiveVoiceTranscript): void => {
    const text = voiceDraftText(turn)
    const composer = composerRef.current
    if (!text || !canDraft || !composer?.acceptsText() || composer.isComposing?.()) {
      return
    }
    composer.appendText(text, { glow: true })
    drafting.current = true
    setOpen(false)
    stopVoiceSession()
    composer.focus({ caretAtEnd: true })
  }

  const active = isActive(state)
  const label = t('components.native-chat.liveVoice.label', 'Voice conversation')
  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen)
        if (!nextOpen) {
          stopVoiceSession()
        }
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="pane-title"
              size="icon-xs"
              aria-label={label}
              onClick={(event) => event.stopPropagation()}
            >
              <AudioLines className="size-3" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        aria-labelledby={titleId}
        align="end"
        side="bottom"
        className="flex max-h-(--radix-popover-content-available-height) w-80 max-w-(--radix-popover-content-available-width) flex-col"
        wheelScroll
        onClick={(event) => event.stopPropagation()}
        onInteractOutside={(event) => {
          if (task?.phase === 'attention' && active) {
            event.preventDefault()
          }
        }}
        // An arriving approval card takes focus before the call hears of it; that is no dismissal.
        onFocusOutside={(event) => {
          if (active) {
            event.preventDefault()
          }
        }}
        onCloseAutoFocus={(event) => {
          if (drafting.current) {
            event.preventDefault()
            drafting.current = false
          }
        }}
      >
        <NativeChatLiveVoicePanel
          titleId={titleId}
          state={state}
          transcripts={transcripts}
          task={task}
          canDraft={canDraft}
          endButton={endButton}
          start={() => startVoiceSession(target, sessionId)}
          stop={() => stopVoiceSession()}
          cancelTask={(id) => activeVoiceCall()?.cancelTask(id)}
          addToDraft={addToDraft}
          openChat={
            chatSessionId && chatSessionId !== sessionId
              ? () =>
                  void openDesktopStructuredSession(
                    {
                      kind: 'history',
                      structuredSession: { sessionId: chatSessionId, workspaceId: worktreeId },
                      agent: 'codex'
                    },
                    { target, retry: 'open' }
                  )
              : undefined
          }
          camera={
            frame && state.phase === 'live' ? (
              <VoiceCamera
                endButton={endButton}
                frame={frame}
                send={(jpeg) => void activeVoiceCall()?.shareFrame(jpeg)}
                cancel={() => activeVoiceCall()?.cancelFrame()}
              />
            ) : null
          }
        />
      </PopoverContent>
    </Popover>
  )
}
