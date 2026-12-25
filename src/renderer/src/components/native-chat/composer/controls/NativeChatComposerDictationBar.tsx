import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ArrowUp, Loader2, Square, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { useShortcutKeyDetails } from '@/lib/keyboard/useShortcutLabel'
import { keepFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ownsUnfocusedNativeChatInput } from '../focus/use-native-chat-root-input-routing'
import { DICTATION_METER_WINDOW_MS } from '../../../../../../shared/speech/dictation/dictation-audio-meter'
import { dispatchDictationControl } from '../../../dictation/dictation-control-events'
import { getDictationMeter, useDictationMeter } from '../../../dictation/dictation-meter-store'
import type { DictationInlineSession } from '../../../dictation/dictation-inline-store'
import { swallowHeldPlainEnterUntilKeyUp } from '../../../dictation/dictation-inline-guards'
import {
  DICTATION_CLOUD_LIMIT_WARNING_SECONDS,
  DICTATION_FINISH_SPINNER_DELAY_MS,
  DictationPillStatus,
  DictationPillWords,
  useDictationDelayedFlag,
  useDictationElapsedSeconds,
  useDictationIsCloudModel
} from '../../../dictation/DictationIndicator'
import { DictationPillFailure } from '../../../dictation/DictationPillFailure'
import { NativeChatComposerPrimaryButton } from './NativeChatComposerPrimaryButton'
import {
  NativeChatComposerActions,
  type NativeChatComposerActionsProps
} from './NativeChatComposerActions'

const WAVEFORM_BARS = 120
const EMPTY_WAVEFORM: readonly number[] = Array.from({ length: WAVEFORM_BARS }, () => 0)

function formatElapsed(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function isPlainEnterKeyEvent(event: KeyboardEvent): boolean {
  return (
    event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
  )
}

function isInteractiveControl(element: Element | null): boolean {
  return (
    element instanceof HTMLElement &&
    element.matches(
      'button, a[href], input, textarea, select, [contenteditable="true"], [role="button"]'
    )
  )
}

/** Mounted unconditionally so screen-reader announcements stay live in waveform, transcript, and cleanup modes. */
function InlineDictationLiveStatus({
  recording,
  status
}: {
  recording: boolean
  status: string
}): React.JSX.Element {
  const t = useTranslate()
  const clipping = useDictationMeter().isClipping && recording
  return (
    <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {clipping ? t('auto.components.dictation.DictationIndicator.4977162383', 'Too loud') : status}
    </span>
  )
}

// Isolated so 50ms meter cadence re-renders only the waveform strip, not the composer.
function InlineDictationWaveform({ recording }: { recording: boolean }): React.JSX.Element {
  const meter = useDictationMeter()
  const [samples, setSamples] = useState<readonly number[]>(EMPTY_WAVEFORM)

  useEffect(() => {
    if (!recording) {
      return
    }
    const sample = (): void => {
      const level = Math.min(1, Math.max(0, getDictationMeter().level))
      setSamples((previous) => [...previous.slice(1), level])
    }
    sample()
    return installWindowVisibilityInterval({ run: sample, intervalMs: DICTATION_METER_WINDOW_MS })
  }, [recording])

  const clipping = recording && meter.isClipping
  return (
    <span
      aria-hidden="true"
      data-testid="inline-dictation-waveform"
      className={cn(
        'flex h-6 min-w-0 flex-1 items-center justify-end gap-1 overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_20px)]',
        !recording && 'opacity-50'
      )}
    >
      {samples.map((level, index) => {
        const height = level > 0.04 ? Math.round(3 + level * 19) : 2
        return (
          <span
            key={index}
            className={cn(
              'w-0.5 shrink-0 rounded-full transition-[height,background-color] duration-75 motion-reduce:transition-none',
              clipping
                ? 'bg-destructive'
                : level > 0.04
                  ? 'bg-foreground/75'
                  : 'bg-muted-foreground/40'
            )}
            style={{ height: `${height}px` }}
          />
        )
      })}
    </span>
  )
}

export type NativeChatComposerDictationBarProps = {
  session: DictationInlineSession
  sendDisabled: boolean
  sendBlockedReason?: string | null
  sendPending?: boolean
  onSend: () => void
  focusComposer?: () => void
}

export function NativeChatComposerActionRow({
  inlineDictation,
  disabled,
  sendHeld,
  launch,
  actions
}: {
  inlineDictation: DictationInlineSession | null
  disabled: boolean
  sendHeld: boolean
  launch: boolean
  actions: NativeChatComposerActionsProps
}): React.JSX.Element {
  if (inlineDictation) {
    return (
      <NativeChatComposerDictationBar
        key={inlineDictation.recordingKey}
        session={inlineDictation}
        sendDisabled={disabled || sendHeld}
        sendBlockedReason={actions.sendBlockedReason}
        sendPending={actions.sendPending}
        onSend={actions.onSend}
        focusComposer={actions.focusComposer}
      />
    )
  }
  return (
    <div className={launch ? 'shrink-0' : 'flex flex-wrap items-center gap-2 pt-0.5'}>
      <NativeChatComposerActions {...actions} />
    </div>
  )
}

/** Inline dictation bar rendered inside the docked chat composer, replacing the dual-stop chrome. */
export function NativeChatComposerDictationBar({
  session,
  sendDisabled,
  sendBlockedReason,
  sendPending = false,
  onSend,
  focusComposer
}: NativeChatComposerDictationBarProps): React.JSX.Element {
  const t = useTranslate()
  const barRef = useRef<HTMLDivElement>(null)
  const dictationState = useAppStoreKey('dictationState')
  const liveText = useAppStoreKey('liveText')
  const isHoldMode = useAppStoreKey(
    'settings',
    (settings) => settings?.voice?.dictationMode === 'hold'
  )
  const shortcut = useShortcutKeyDetails('voice.dictation')
  const cloudModel = useDictationIsCloudModel()
  const [showLiveText, setShowLiveText] = useState(false)

  const finishing = dictationState === 'stopping'
  const recording =
    dictationState === 'listening' || (dictationState === 'starting' && session.captureLive)
  const seconds = useDictationElapsedSeconds(
    recording,
    session.recordingStartedAt,
    session.recordingStoppedAt
  )
  const showStopSpinner = useDictationDelayedFlag(
    finishing && session.queued !== 'chat',
    DICTATION_FINISH_SPINNER_DELAY_MS
  )
  const nearCloudLimit = cloudModel && seconds >= DICTATION_CLOUD_LIMIT_WARNING_SECONDS
  const failedKind = dictationState === 'error' ? session.failure : null
  const { committed, speechPending } = liveText
  const tentative = liveText.tentative.trim()
  const { cleaning, queued } = session
  const sendingQueued = (finishing && queued === 'chat') || sendPending

  const handleEnterSend = useEffectEvent((event: KeyboardEvent) => {
    if (
      failedKind !== null ||
      sendDisabled ||
      sendingQueued ||
      !isPlainEnterKeyEvent(event) ||
      isImeOwnedKeyboardEvent(event) ||
      hasVisibleOverlay({ ignoreDismissed: true })
    ) {
      return
    }
    const bar = barRef.current
    if (!bar) {
      return
    }
    const activeEl = bar.ownerDocument.activeElement
    if (isInteractiveControl(activeEl)) {
      return
    }
    const chatRoot = bar.closest<HTMLElement>('[data-native-chat-root]')
    const unfocusedBody =
      activeEl === null ||
      activeEl === bar.ownerDocument.body ||
      activeEl === bar.ownerDocument.documentElement
    const focusedHere = unfocusedBody
      ? ownsUnfocusedNativeChatInput(chatRoot)
      : bar.contains(activeEl) || (chatRoot !== null && chatRoot.contains(activeEl))
    if (!focusedHere) {
      return
    }
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!event.repeat) {
      swallowHeldPlainEnterUntilKeyUp()
      onSend()
    }
  })

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => handleEnterSend(event)
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [])

  const status = cleaning
    ? t('components.dictation.DictationIndicator.cleaningUp', 'Cleaning up…')
    : finishing
      ? t('auto.components.dictation.DictationIndicator.finishing', 'Finishing…')
      : t('auto.components.dictation.DictationIndicator.listening', 'Listening…')
  const announced = nearCloudLimit
    ? `${status} ${t('auto.components.dictation.DictationIndicator.oneMinuteLeft', 'One minute left.')}`
    : queued === 'chat' && !cleaning
      ? t(
          'auto.components.dictation.DictationIndicator.sendsWhenLanded',
          'Sends when the text lands'
        )
      : status

  const cancelLabel = cleaning
    ? t('components.dictation.DictationIndicator.skipCleanup', 'Skip cleanup')
    : t('auto.components.dictation.DictationIndicator.cancel', 'Cancel')
  const stopLabel = t('components.native-chat.composer.stopDictation', 'Stop dictation')
  const sendLabel = sendBlockedReason ?? t('components.native-chat.composer.send', 'Send')
  const toggleTranscriptLabel = showLiveText
    ? t('components.native-chat.composer.showWaveform', 'Show waveform')
    : t('components.native-chat.composer.showLiveTranscription', 'Show live transcription')

  if (failedKind) {
    return (
      <div
        ref={barRef}
        data-testid="native-chat-dictation-bar"
        className="flex min-h-10 w-full items-center gap-2 px-1 text-sm text-foreground"
        {...keepFocusPressProps}
      >
        <DictationPillFailure kind={failedKind} />
      </div>
    )
  }

  const showingWords = !cleaning && (committed || tentative || speechPending)

  return (
    <div
      ref={barRef}
      data-testid="native-chat-dictation-bar"
      className="flex min-h-10 w-full items-center gap-2 px-1 text-sm text-foreground"
      {...keepFocusPressProps}
    >
      <InlineDictationLiveStatus recording={recording} status={announced} />
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-round"
            aria-label={cancelLabel}
            onClick={() => dispatchDictationControl('cancel')}
          >
            <X className="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {cancelLabel}
        </TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={toggleTranscriptLabel}
            aria-pressed={showLiveText}
            onClick={() => setShowLiveText((previous) => !previous)}
            className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1.5 text-left outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring"
          >
            {cleaning ? (
              <DictationPillStatus label={status} />
            ) : showLiveText ? (
              showingWords ? (
                <DictationPillWords
                  committed={committed}
                  tentative={tentative}
                  speechPending={speechPending}
                />
              ) : (
                <DictationPillStatus label={status} />
              )
            ) : (
              <InlineDictationWaveform recording={recording} />
            )}
            <span
              aria-hidden="true"
              className={cn(
                'w-9 shrink-0 text-right text-xs tabular-nums text-muted-foreground',
                nearCloudLimit && 'text-chat-warning'
              )}
            >
              {formatElapsed(seconds)}
            </span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {toggleTranscriptLabel}
        </TooltipContent>
      </Tooltip>

      <div className="flex shrink-0 items-center gap-1.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <NativeChatComposerPrimaryButton
              variant="composer-secondary"
              focusComposer={focusComposer}
              aria-label={stopLabel}
              disabled={finishing}
              onClick={(event) => {
                if (event.detail <= 1) {
                  dispatchDictationControl('stop')
                }
              }}
            >
              {showStopSpinner ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Square className="size-3 fill-current" />
              )}
            </NativeChatComposerPrimaryButton>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            <span className="flex items-center gap-1.5">
              {stopLabel}
              {!isHoldMode && shortcut.keys.length > 0 ? (
                <ShortcutKeyCombo keys={shortcut.keys} doubleTap={shortcut.doubleTap} />
              ) : null}
            </span>
          </TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex">
              <NativeChatComposerPrimaryButton
                variant="composer-primary"
                focusComposer={focusComposer}
                aria-label={sendLabel}
                aria-busy={sendingQueued || undefined}
                disabled={sendDisabled}
                onClick={(event) => {
                  if (event.detail <= 1 && !sendingQueued) {
                    onSend()
                  }
                }}
              >
                {sendingQueued ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <ArrowUp className="size-4" />
                )}
              </NativeChatComposerPrimaryButton>
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {sendLabel}
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}
