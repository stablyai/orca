import { ArrowUp, Mic, MicOff, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { DictationGrapes } from '../dictation/DictationGrapes'
import { useDictationMeter } from '../dictation/dictation-meter-store'
import { LiveCallModelMenu } from './LiveCallModelMenu'
import { liveCallShowsTextWhileSpeaking, useSpeechCatalog } from './live-call-models'
import { liveCallControls, useLiveCall } from './live-call-store'

function LiveCallMeter(): React.JSX.Element {
  const meter = useDictationMeter()
  const phase = useLiveCall((state) => state.phase)
  return phase === 'muted' ? (
    <MicOff aria-hidden className="mx-1 size-3.5 shrink-0" />
  ) : (
    <DictationGrapes level={meter.level} active={phase === 'listening'} className="h-5 w-9" />
  )
}

function CallIconButton({
  label,
  onClick,
  disabled,
  children
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          className="shrink-0 pointer-coarse:size-8"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

/** The running call's one row: that it listens, which model hears it, and mute and end. */
export function LiveCallControlRow(): React.JSX.Element {
  const t = useTranslate()
  const phase = useLiveCall((state) => state.phase)
  const notice = useLiveCall((state) => state.notice)
  const hasWords = useLiveCall((state) => state.segments.some((segment) => segment.text.trim()))
  const muted = phase === 'muted'
  const status =
    notice === 'agent-stopped'
      ? t('components.live-call.notice.stopped', 'Stopped the agent')
      : notice === 'nothing-to-stop'
        ? t('components.live-call.notice.nothingToStop', 'Nothing to stop')
        : notice === 'discarded'
          ? t('components.live-call.notice.discarded', 'Discarded')
          : muted
            ? t('components.live-call.status.muted', 'Muted')
            : phase === 'starting'
              ? t('components.live-call.status.starting', 'Starting…')
              : t('components.live-call.status.listening', 'Listening')
  return (
    <div className="flex min-w-0 items-center gap-1">
      <LiveCallMeter />
      <span role="status" className="shrink-0 font-medium text-foreground">
        {status}
      </span>
      <span className="flex min-w-0 flex-1 justify-end">
        <LiveCallModelMenu />
      </span>
      <CallIconButton
        label={t('components.live-call.sendNow', 'Send now')}
        disabled={!hasWords}
        onClick={() => liveCallControls()?.sendNow()}
      >
        <ArrowUp className="size-3.5" />
      </CallIconButton>
      <CallIconButton
        label={
          muted
            ? t('components.live-call.unmute', 'Unmute microphone')
            : t('components.live-call.mute', 'Mute microphone')
        }
        onClick={() => liveCallControls()?.setMuted(!muted)}
      >
        {muted ? <MicOff className="size-3.5" /> : <Mic className="size-3.5" />}
      </CallIconButton>
      <CallIconButton
        label={t('components.live-call.end', 'End call')}
        onClick={() => liveCallControls()?.end()}
      >
        <X className="size-3.5" />
      </CallIconButton>
    </div>
  )
}

/** The words of the call not sent yet: waiting turns, then the turn being spoken, its open phrase dimmed. */
export function LiveCallTranscript(): React.JSX.Element | null {
  const t = useTranslate()
  const segments = useLiveCall((state) => state.segments)
  const waiting = useLiveCall((state) => state.waiting)
  const modelId = useLiveCall((state) => state.modelId)
  const model = useSpeechCatalog().find((candidate) => candidate.id === modelId)
  const spoken = segments.filter((segment) => segment.text.trim())
  if (waiting.length === 0 && spoken.length === 0) {
    return model && !liveCallShowsTextWhileSpeaking(model) ? (
      <p className="px-1 pt-0.5 text-xs">
        {t('components.live-call.pauseTextHint', 'With this model, text appears after each pause.')}
      </p>
    ) : null
  }
  return (
    // Bottom-anchored, so a long turn shows its latest words.
    <div className="flex max-h-15 flex-col justify-end overflow-hidden px-1 pt-0.5">
      <p data-live-call-transcript="" className="text-sm [overflow-wrap:anywhere] text-foreground">
        {waiting.length > 0 ? (
          <span
            title={t('components.live-call.waiting', 'Waiting for the chat to take it')}
            className="italic"
          >
            {waiting.join(' ')}{' '}
          </span>
        ) : null}
        {spoken.map((segment) => (
          <span key={segment.id} className={segment.final ? undefined : 'text-muted-foreground'}>
            {segment.text}{' '}
          </span>
        ))}
      </p>
    </div>
  )
}
