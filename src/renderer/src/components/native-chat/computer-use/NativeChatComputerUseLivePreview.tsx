import { useEffect, useState } from 'react'
import { MousePointerClick } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useWindowStreamVisible } from '@/lib/window-activity/use-window-stream-visibility'
import { delayUnlessAborted } from '../../../../../shared/concurrency/abort-aware-delay'
import type {
  ComputerLivePreviewScope,
  ComputerLivePreviewState,
  ComputerLivePreviewTarget
} from '../../../../../shared/computer/computer-use-runtime-types'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import { NativeChatComposerTabStrip } from '../composer/controls/NativeChatComposerTabStrip'
import {
  clampComputerUsePreviewPosition,
  computerUsePreviewWidth,
  NativeChatComputerUsePreview,
  type ComputerUsePreviewPosition
} from './NativeChatComputerUsePreview'

const TARGET_POLL_MS = 2_000
const LIVE_FRAME_MS = 300
// Without pixels there is nothing to animate; check back slowly for the window or a new target.
const RETRY_FRAME_MS = 1_500
// A denied permission check holds the helper for seconds, so ask rarely until it is granted.
const PERMISSION_RETRY_MS = 10_000
const LATE_FRAME_MS = 2_500
// The turn's start is read on this machine and the agent's last use on the host; allow for the gap.
const TURN_START_SLACK_MS = 2_000

type Poll = {
  sessionId: string
  key: string
  /** The window the agent used during the running turn, or null when it used none. */
  target: ComputerLivePreviewTarget | null
  answer: ComputerLivePreviewState | null
  late: boolean
}

function nextPollMs(answer: ComputerLivePreviewState | null, frames: boolean): number | null {
  if (!frames || answer?.state === 'live') {
    return frames ? LIVE_FRAME_MS : TARGET_POLL_MS
  }
  if (answer?.state === 'unavailable' && answer.reason === 'unsupported') {
    return null
  }
  return answer?.state === 'unavailable' && answer.reason === 'permission_denied'
    ? PERMISSION_RETRY_MS
    : RETRY_FRAME_MS
}

/** Polls this chat's computer-use target while its turn runs, and frames of it while the preview is open. */
function useComputerUseLivePreview(
  sessionId: string,
  polling: boolean,
  wantFrames: ComputerLivePreviewScope | null,
  workingStartedAt: number | null | undefined
): Poll | null {
  const key = `${sessionId}\0${workingStartedAt ?? ''}`
  const [stored, setPoll] = useState<Poll | null>(null)
  // After the turn the chat's last answer stays, so its open preview can show the final frame retired.
  const poll = stored?.key === key || (!polling && stored?.sessionId === sessionId) ? stored : null
  const scope = polling && poll?.target ? wantFrames : null
  const frames = scope !== null
  // Each run of frames starts empty, so a frame from before a pause or of the other scope never shows as live.
  const [scopeWas, setScopeWas] = useState(scope)
  if (scopeWas !== scope) {
    setScopeWas(scope)
    if (frames) {
      setPoll((current) => current && { ...current, answer: null, late: false })
    }
  }
  useEffect(() => {
    if (!polling) {
      return
    }
    const stop = new AbortController()
    void (async () => {
      while (!stop.signal.aborted) {
        const started = Date.now()
        // Local only: a session id names a chat on its own host, and only this host's screen is here.
        const request = callRuntimeRpc<ComputerLivePreviewState>(
          { kind: 'local' },
          'computer.livePreview',
          frames ? { sessionId, frame: true, scope } : { sessionId },
          { background: true, timeoutMs: 15_000 }
        ).catch(() => null)
        const late = await Promise.race([
          request.then(() => false),
          delayUnlessAborted(LATE_FRAME_MS, stop.signal).then(() => frames)
        ])
        if (late && !stop.signal.aborted) {
          setPoll((current) => current && { ...current, late: true })
        }
        const answer = await request
        if (stop.signal.aborted) {
          return
        }
        const turnAgeMs = workingStartedAt ? Date.now() - workingStartedAt : Infinity
        const target =
          answer &&
          answer.state !== 'idle' &&
          answer.target.ageMs <= turnAgeMs + TURN_START_SLACK_MS
            ? answer.target
            : null
        // Target-only polls repeat every few seconds; only a different window re-renders.
        setPoll((current) =>
          !frames && current?.key === key && current.target?.revision === target?.revision
            ? current
            : {
                sessionId,
                key,
                target,
                answer: frames ? answer : current?.key === key ? current.answer : null,
                late: false
              }
        )
        const wait = nextPollMs(answer, frames)
        if (wait === null) {
          return
        }
        await delayUnlessAborted(Math.max(0, wait - (Date.now() - started)), stop.signal)
      }
    })()
    return () => stop.abort()
  }, [frames, key, polling, scope, sessionId, workingStartedAt])
  return poll
}

// The person's last choice, so the next preview opens the same way; window-only until they pick the screen.
let lastScope: ComputerLivePreviewScope = 'window'

function openComputerUseSettings(): void {
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  openSettingsTarget({ pane: 'computer-use', repoId: null })
  openSettingsPage()
}

/** Offers a live preview of the window a local chat's agent is using through computer use. */
export function NativeChatComputerUseLivePreview(props: {
  pane: Pick<NativeChatStructuredViewProps, 'sessionId' | 'target' | 'isVisible'>
  chat: { isWorking: boolean; workingStartedAt: number | null | undefined }
}): React.JSX.Element | null {
  const t = useTranslate()
  const { sessionId, isVisible } = props.pane
  // A remote chat's agent acts on its host's screen, which this machine cannot show.
  const local = props.pane.target.kind === 'local'
  const windowVisible = useWindowStreamVisible()
  // Keyed by chat: a pane that switches chats must not carry the last chat's preview over.
  const [opened, setOpened] = useState<{
    sessionId: string
    position: ComputerUsePreviewPosition
    target: ComputerLivePreviewTarget
    scope: ComputerLivePreviewScope
    shown: boolean
  } | null>(null)
  const placed = opened?.sessionId === sessionId ? opened : null
  const open = placed?.shown ? placed : null
  const poll = useComputerUseLivePreview(
    sessionId,
    local && props.chat.isWorking && isVisible,
    open && windowVisible ? open.scope : null,
    props.chat.workingStartedAt
  )
  if (!local) {
    return null
  }
  const answerTarget = poll?.answer && poll.answer.state !== 'idle' ? poll.answer.target : null
  // The open preview polls faster, so it names a new window first.
  const target = poll?.target ? (answerTarget ?? poll.target) : null
  return (
    <>
      {target && props.chat.isWorking ? (
        <NativeChatComposerTabStrip data-native-chat-computer-use="">
          <MousePointerClick aria-hidden className="mt-1 size-3.5 shrink-0" />
          <p
            className="min-w-0 flex-1 truncate py-0.5"
            title={target.windowTitle || target.appName}
          >
            <span className="font-semibold text-foreground">
              {t('components.native-chat.computer-use-preview.strip-label', 'Computer use')}
            </span>{' '}
            {target.windowTitle ? `${target.appName} — ${target.windowTitle}` : target.appName}
          </p>
          <Button
            variant="ghost"
            size="xs"
            className="shrink-0"
            aria-pressed={open !== null}
            // A mouse press keeps the caret in the composer; the keyboard still reaches the button.
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              const bounds = event.currentTarget
                .closest('[data-native-chat-root]')
                ?.getBoundingClientRect()
              const scope = placed?.scope ?? lastScope
              // Reopening returns the panel to where the person last left it.
              const position = placed?.position ?? {
                x: (bounds?.right ?? window.innerWidth) - computerUsePreviewWidth(scope) - 16,
                y: (bounds?.top ?? 0) + 56
              }
              setOpened({
                sessionId,
                target,
                scope,
                position: clampComputerUsePreviewPosition(position, scope),
                shown: !open
              })
            }}
          >
            {open
              ? t('components.native-chat.computer-use-preview.hide', 'Hide live preview')
              : t('components.native-chat.computer-use-preview.show', 'Show live preview')}
          </Button>
        </NativeChatComposerTabStrip>
      ) : null}
      {open && isVisible ? (
        <NativeChatComputerUsePreview
          answer={poll?.answer ?? null}
          target={answerTarget ?? open.target}
          ended={!props.chat.isWorking || poll?.target === null}
          late={poll?.late === true}
          scope={open.scope}
          onScopeChange={(scope) => {
            lastScope = scope
            setOpened({
              ...open,
              scope,
              position: clampComputerUsePreviewPosition(open.position, scope)
            })
          }}
          position={open.position}
          onMove={(position) => setOpened({ ...open, position })}
          onClose={() => setOpened({ ...open, shown: false })}
          onOpenPermissionSettings={openComputerUseSettings}
        />
      ) : null}
    </>
  )
}
