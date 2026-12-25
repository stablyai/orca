import { useEffect, useRef, useState } from 'react'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useShortcutKeyDetails } from '@/lib/keyboard/useShortcutLabel'
import { useTranslate } from '@/i18n/use-translate'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ArrowUp, Check, CornerDownLeft, Loader2 } from 'lucide-react'
import { isDictationPillShown } from './dictation-session-machine'
import { dictationSeparators } from '../../../../shared/speech/dictation/dictation-transcript-spacing'
import { CLOUD_DICTATION_MAX_SECONDS } from '../../../../shared/rpc-contract/speech/speech-params'
import { dispatchDictationControl } from './dictation-control-events'
import { DictationGrapes } from './DictationGrapes'
import { useDictationMeter } from './dictation-meter-store'
import { useIsInlineDictationHosted } from './dictation-inline-store'
import type { DictationPillAnchor } from './dictation-pill-anchor'
import { DictationPillCloseButton, DictationPillFailure } from './DictationPillFailure'
import { DictationPillShell } from './DictationPillShell'
import { DictationSetupPill } from './DictationSetupPill'
import { loadSpeechCatalog } from './speech-model-update-check'
import type { SpeechModelUpdateTarget } from './speech-model-update-target'
import type { DictationFailureKind } from './dictation-toasts'
import type { DictationQueuedSendKind } from './use-dictation-queued-send'
import type { DictationCleanupNotice } from './use-dictation-cleanup'
import { DictationCleanupNoticePill } from './DictationCleanupNoticePill'

// The finish button turns into a spinner only when finishing is slow enough to notice.
export const DICTATION_FINISH_SPINNER_DELAY_MS = 200
// The timer warns a minute before cloud dictation stops.
export const DICTATION_CLOUD_LIMIT_WARNING_SECONDS = CLOUD_DICTATION_MAX_SECONDS - 60

type DictationIndicatorProps = {
  /** The mic is recording (and buffering) while the speech engine is still starting. */
  captureLive: boolean
  /** Shared performance.now() timestamps so inline/floating handoffs keep one frozen clock. */
  recordingStartedAt?: number | null
  recordingStoppedAt?: number | null
  anchor: DictationPillAnchor | null
  /** Set while the error pill shows a failed recording that can be retried. */
  failure: DictationFailureKind | null
  /** A send waiting for this dictation's words to land. */
  queued: DictationQueuedSendKind | null
  cleanup: {
    /** AI cleanup is running on the finished dictation's words. */
    cleaning: boolean
    notice: DictationCleanupNotice | null
    dismissNotice: () => void
  }
}

type DictationSetupProps = {
  /** Set while the pill offers the download the selected model needs instead of recording. */
  setup: SpeechModelUpdateTarget | null
  onSetupClose: () => void
}

export function DictationIndicator({
  setup,
  onSetupClose,
  ...props
}: DictationIndicatorProps & DictationSetupProps) {
  const dictationState = useAppStoreKey('dictationState')
  const inlineHosted = useIsInlineDictationHosted()
  if (isDictationPillShown(dictationState)) {
    return inlineHosted ? null : <DictationPill {...props} />
  }
  if (setup) {
    return <DictationSetupPill target={setup} anchor={props.anchor} onClose={onSetupClose} />
  }
  const { notice, dismissNotice } = props.cleanup
  return notice ? <DictationCleanupNoticePill notice={notice} onClose={dismissNotice} /> : null
}

function formatElapsed(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export function DictationPillElapsed({
  seconds,
  warning = false
}: {
  seconds: number
  warning?: boolean
}) {
  return (
    <span
      aria-hidden
      className={cn(
        'w-9 shrink-0 text-right text-xs tabular-nums text-muted-foreground',
        warning && 'text-status-warning-text'
      )}
    >
      {formatElapsed(seconds)}
    </span>
  )
}

function elapsedFromClock(startedAt: number, stoppedAt?: number | null): number {
  return Math.max(0, Math.floor(((stoppedAt ?? performance.now()) - startedAt) / 1000))
}

/** Seconds since `running` first turned on (or `sharedStartedAt`); freezes at `sharedStoppedAt` across handoffs. */
export function useDictationElapsedSeconds(
  running: boolean,
  sharedStartedAt?: number | null,
  sharedStoppedAt?: number | null
): number {
  const startedAtRef = useRef<number | null>(null)
  const [seconds, setSeconds] = useState(() =>
    sharedStartedAt != null ? elapsedFromClock(sharedStartedAt, sharedStoppedAt) : 0
  )
  useEffect(() => {
    if (sharedStartedAt != null) {
      startedAtRef.current = sharedStartedAt
    }
    if (!running) {
      return
    }
    if (startedAtRef.current === null) {
      startedAtRef.current = performance.now()
    }
    const startedAt = startedAtRef.current
    // Measured from the start, so ticks skipped while the window is hidden don't drift it.
    return installWindowVisibilityInterval({
      run: () => setSeconds(elapsedFromClock(startedAt)),
      intervalMs: 250
    })
  }, [running, sharedStartedAt])
  if (!running && sharedStartedAt != null && sharedStoppedAt != null) {
    return elapsedFromClock(sharedStartedAt, sharedStoppedAt)
  }
  return seconds
}

// The paired web client has no catalog; its host caps itself.
export function useDictationIsCloudModel(): boolean {
  const modelId = useAppStoreKey('settings', (settings) => settings?.voice?.sttModel)
  const [cloud, setCloud] = useState(false)
  useEffect(() => {
    let current = true
    void loadSpeechCatalog().then((catalog) => {
      if (current) {
        setCloud(catalog.some((model) => model.id === modelId && model.provider !== 'local'))
      }
    })
    return () => {
      current = false
    }
  }, [modelId])
  return cloud
}

export function useDictationDelayedFlag(on: boolean, delayMs: number): boolean {
  const [delayed, setDelayed] = useState(false)
  useEffect(() => {
    if (!on) {
      setDelayed(false)
      return
    }
    const id = window.setTimeout(() => setDelayed(true), delayMs)
    return () => window.clearTimeout(id)
  }, [on, delayMs])
  return delayed
}

// Only this re-renders per meter tick, not the whole pill.
function DictationPillMeter({ recording, status }: { recording: boolean; status: string }) {
  const t = useTranslate()
  const meter = useDictationMeter()
  const clipping = recording && meter.isClipping
  return (
    <>
      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {clipping
          ? t('auto.components.dictation.DictationIndicator.4977162383', 'Too loud')
          : status}
      </span>
      <DictationGrapes
        level={meter.level}
        active={recording}
        className={cn(clipping && 'text-destructive')}
      />
    </>
  )
}

// Words heard but not committed yet: they land at the next pause.
function DictationPendingDots() {
  return (
    <span className="ml-1.5 inline-flex gap-1 align-middle">
      {[0, 150, 300].map((delayMs) => (
        <span
          key={delayMs}
          className="size-1 animate-pulse rounded-full bg-muted-foreground motion-reduce:animate-none"
          style={{ animationDelay: `${delayMs}ms` }}
        />
      ))}
    </span>
  )
}

/** Words heard so far, right-aligned so the newest stay in view; older ones fade off the left edge. */
export function DictationPillWords({
  committed,
  tentative,
  speechPending
}: {
  committed: string
  tentative: string
  speechPending: boolean
}) {
  return (
    <span
      aria-hidden
      className="flex h-6 min-w-0 flex-1 items-center justify-end overflow-hidden whitespace-nowrap [mask-image:linear-gradient(to_right,transparent,black_24px)]"
    >
      <span className="shrink-0">
        {committed}
        {dictationSeparators(committed, tentative, '').leading}
        <span className="text-muted-foreground">{tentative}</span>
        {speechPending ? <DictationPendingDots /> : null}
      </span>
    </span>
  )
}

export function DictationPillStatus({ label }: { label: string }) {
  return (
    <span aria-hidden className="min-w-0 flex-1 truncate text-muted-foreground">
      {label}
    </span>
  )
}

export function DictationPillFinishButton({
  label,
  showShortcut = true
}: {
  label: string
  /** Hold mode finishes on release, so the toggle shortcut does not apply. */
  showShortcut?: boolean
}) {
  const shortcut = useShortcutKeyDetails('voice.dictation')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-xs-round"
          aria-label={label}
          onClick={() => dispatchDictationControl('stop')}
        >
          <Check className="size-3.5" strokeWidth={2.5} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        <span className="flex items-center gap-1.5">
          {label}
          {showShortcut && shortcut.keys.length > 0 ? (
            <ShortcutKeyCombo keys={shortcut.keys} doubleTap={shortcut.doubleTap} />
          ) : null}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}

function DictationPill({
  captureLive,
  recordingStartedAt,
  recordingStoppedAt,
  anchor,
  failure,
  queued,
  cleanup
}: DictationIndicatorProps) {
  const t = useTranslate()
  const dictationState = useAppStoreKey('dictationState')
  const liveText = useAppStoreKey('liveText')
  const isHoldMode = useAppStoreKey(
    'settings',
    (settings) => settings?.voice?.dictationMode === 'hold'
  )
  const cloudModel = useDictationIsCloudModel()

  const finishing = dictationState === 'stopping'
  const recording = dictationState === 'listening' || (dictationState === 'starting' && captureLive)
  // Counts recorded time, so it waits for the mic to open.
  const seconds = useDictationElapsedSeconds(recording, recordingStartedAt, recordingStoppedAt)
  const showSpinner = useDictationDelayedFlag(finishing, DICTATION_FINISH_SPINNER_DELAY_MS)
  const nearCloudLimit = cloudModel && seconds >= DICTATION_CLOUD_LIMIT_WARNING_SECONDS
  const failedKind = dictationState === 'error' ? failure : null
  const { committed, speechPending } = liveText
  const tentative = liveText.tentative.trim()
  const { cleaning } = cleanup
  // While cleaning up, the pill says so; the queued send shows again once the text lands.
  const queuedStatus = cleaning
    ? null
    : queued === 'chat'
      ? t(
          'auto.components.dictation.DictationIndicator.sendsWhenLanded',
          'Sends when the text lands'
        )
      : queued === 'terminal'
        ? t(
            'auto.components.dictation.DictationIndicator.entersWhenLanded',
            'Presses Enter when the text lands'
          )
        : null
  const status = cleaning
    ? t('components.dictation.DictationIndicator.cleaningUp', 'Cleaning up…')
    : finishing
      ? t('auto.components.dictation.DictationIndicator.finishing', 'Finishing…')
      : t('auto.components.dictation.DictationIndicator.listening', 'Listening…')
  const announced = nearCloudLimit
    ? `${status} ${t('auto.components.dictation.DictationIndicator.oneMinuteLeft', 'One minute left.')}`
    : (queuedStatus ?? status)
  const cancelLabel = cleaning
    ? t('components.dictation.DictationIndicator.skipCleanup', 'Skip cleanup')
    : t('auto.components.dictation.DictationIndicator.cancel', 'Cancel')
  const finishLabel = t('auto.components.dictation.DictationIndicator.finish', 'Finish')

  return (
    <DictationPillShell
      anchor={anchor}
      testId="dictation-indicator"
      className={cn(failedKind && 'border-destructive/40')}
    >
      {failedKind ? (
        <DictationPillFailure kind={failedKind} anchor={anchor} />
      ) : (
        <>
          <DictationPillCloseButton label={cancelLabel} />
          <DictationPillMeter recording={recording} status={announced} />
          {queuedStatus ? (
            <span
              aria-hidden
              className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground"
            >
              {queued === 'chat' ? (
                <ArrowUp className="size-3.5 shrink-0" />
              ) : (
                <CornerDownLeft className="size-3.5 shrink-0" />
              )}
              <span className="truncate">{queuedStatus}</span>
            </span>
          ) : !cleaning && (committed || tentative || speechPending) ? (
            <DictationPillWords
              committed={committed}
              tentative={tentative}
              speechPending={speechPending}
            />
          ) : (
            <DictationPillStatus label={status} />
          )}
          <DictationPillElapsed seconds={seconds} warning={nearCloudLimit} />
          {finishing ? (
            <span
              aria-hidden
              className="grid size-6 shrink-0 place-items-center rounded-full bg-secondary text-muted-foreground"
            >
              {showSpinner ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Check className="size-3.5" strokeWidth={2.5} />
              )}
            </span>
          ) : (
            <DictationPillFinishButton label={finishLabel} showShortcut={!isHoldMode} />
          )}
        </>
      )}
    </DictationPillShell>
  )
}
