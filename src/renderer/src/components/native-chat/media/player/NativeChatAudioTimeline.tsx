import { useEffect } from 'react'
import { Pause, Play } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  audioWaveformPath,
  formatAudioTime
} from '../../../../../../shared/native-chat/media/audio-waveform'
import { useAudioTimeline } from '../../../../../../shared/native-chat/media/use-audio-timeline'
import { readNativeChatAudioBytes } from './native-chat-audio-bytes'

/** Play/Pause, a waveform that seeks, and the time. Drawn inside a paragraph, so spans only. */
export function NativeChatAudioTimeline({
  src,
  name,
  visible,
  drawOnPlay,
  onError
}: {
  src: string | undefined
  name: string
  visible: boolean
  drawOnPlay: boolean
  onError: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { audioRef, audioProps, time, duration, playing, bars, toggle, seek } = useAudioTimeline(
    src,
    readNativeChatAudioBytes,
    drawOnPlay
  )
  useEffect(() => {
    if (!visible) {
      audioRef.current?.pause()
    }
  }, [audioRef, visible])
  const playLabel = playing
    ? t('components.native-chat.notes.pause', 'Pause')
    : t('components.native-chat.notes.play', 'Play')
  const path = audioWaveformPath(bars)
  const left = duration > 0 ? 100 - (Math.min(time, duration) / duration) * 100 : 100
  const shownTime = formatAudioTime(time)
  const shownLength = formatAudioTime(duration)
  return (
    <>
      <audio ref={audioRef} {...audioProps} aria-label={name} onError={onError} />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={`${playLabel}: ${name}`}
        disabled={!src}
        onClick={toggle}
      >
        {playing ? <Pause className="fill-current" /> : <Play className="fill-current" />}
      </Button>
      <span className="relative block h-8 min-w-0 flex-1 rounded-sm has-focus-visible:ring-2 has-focus-visible:ring-ring">
        {[
          { tone: 'text-muted-foreground/40', clip: undefined },
          { tone: 'text-foreground', clip: `inset(0 ${left}% 0 0)` }
        ].map(({ tone, clip }) => (
          <svg
            key={tone}
            aria-hidden
            viewBox="0 0 64 1"
            preserveAspectRatio="none"
            className={`absolute inset-0 size-full ${tone}`}
            style={{ clipPath: clip }}
          >
            <path
              d={path}
              stroke="currentColor"
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        ))}
        <input
          type="range"
          aria-label={t('components.native-chat.notes.seek', 'Position')}
          aria-valuetext={t('components.native-chat.notes.seekValue', '{{time}} of {{duration}}', {
            time: shownTime,
            duration: shownLength
          })}
          min={0}
          max={duration}
          step={duration > 0 ? duration / 100 : 1}
          value={Math.min(time, duration)}
          disabled={duration === 0}
          onChange={(event) => seek(Number(event.currentTarget.value))}
          className="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default"
        />
      </span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {duration > 0 ? `${shownTime} / ${shownLength}` : shownTime}
      </span>
    </>
  )
}
