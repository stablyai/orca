import { Pause, Play } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { formatNativeChatNoteTime } from '../native-chat-media-notes'
import type { useNativeChatVideoNotes } from './use-native-chat-video-notes'

/** Play/Pause, the time, a position slider with a tick at each noted frame, and speed. `canMove`
 *  refuses playing or seeking while a note on the shown frame isn't added yet; it says why. */
export function NativeChatVideoTransport({
  video
}: {
  video: Pick<ReturnType<typeof useNativeChatVideoNotes>, 'player' | 'noteTimes' | 'canMove'>
}): React.JSX.Element {
  const t = useTranslate()
  // `noteTimes`: one time per noted frame.
  const { player, noteTimes, canMove } = video
  const { time, duration, playing, speed, hasLength } = player
  const playLabel = playing
    ? t('components.native-chat.notes.pause', 'Pause')
    : t('components.native-chat.notes.play', 'Play')
  return (
    <div className="pointer-events-auto flex w-[min(32rem,100%)] items-center gap-1.5 rounded-xl border border-media-surface-border bg-media-surface px-1.5 py-1 text-media-paper-foreground shadow-floating backdrop-blur-md">
      <Button
        type="button"
        variant="media-dock-ghost"
        size="icon-toolbar"
        aria-label={playLabel}
        title={playLabel}
        onClick={() => canMove() && player.togglePlay()}
      >
        {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
      </Button>
      {/* Paused, the time shows tenths: the frame a note goes on can be told from its neighbours. */}
      <span className="shrink-0 text-xs text-media-paper-foreground/85 tabular-nums">
        {formatNativeChatNoteTime(time, !playing)}
        {duration > 0 ? ` / ${formatNativeChatNoteTime(duration, false)}` : ''}
      </span>
      <span className="relative flex min-w-0 flex-1 items-center">
        <input
          type="range"
          aria-label={t('components.native-chat.notes.seek', 'Position')}
          min={0}
          max={duration || 0}
          step={0.01}
          value={Math.min(time, duration || 0)}
          disabled={!hasLength}
          title={
            hasLength
              ? undefined
              : t(
                  'components.native-chat.notes.noLength',
                  'Notes need a video with a known length.'
                )
          }
          onChange={(event) => {
            if (canMove()) {
              player.seek(Number(event.currentTarget.value))
            }
          }}
          className="h-4 min-w-0 flex-1 accent-media-note"
        />
        {duration > 0
          ? noteTimes.map((at) => (
              <span
                key={at}
                aria-hidden
                className="pointer-events-none absolute top-0 h-1 w-0.5 -translate-x-1/2 rounded-full bg-media-note"
                style={{ left: `${Math.min(100, (at / duration) * 100)}%` }}
              />
            ))
          : null}
      </span>
      <Button
        type="button"
        variant="media-dock-ghost"
        size="toolbar"
        aria-label={t('components.native-chat.notes.speed', 'Playback speed {{speed}}×', {
          speed
        })}
        onClick={player.cycleSpeed}
      >
        <span className="tabular-nums">{speed}×</span>
      </Button>
    </div>
  )
}
