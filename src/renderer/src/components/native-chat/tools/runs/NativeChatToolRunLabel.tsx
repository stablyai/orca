import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import { handleShimmerAnimationStart } from '@/components/ui/shared-animation-clock'
import { NATIVE_CHAT_LIVE_SHIMMER } from '../../conversation/turns/NativeChatLiveClock'

/** A run header's words: one cut line while live or naming its one call; the tool detail carries the full command. */
export function NativeChatToolRunLabel({
  ownWords,
  found,
  sentence,
  live,
  running,
  besideCall
}: {
  ownWords: string | null
  /** The words Find matched, shown uncut. */
  found: string | null
  sentence: string
  live: boolean
  running: boolean
  /** The newest call is drawn after the words, which then keep their width. */
  besideCall: boolean
}): React.JSX.Element {
  const oneLine = ownWords ? found === null : live
  return (
    <span
      ref={running ? observeOffscreenAnimation : undefined}
      dir={ownWords ? 'auto' : undefined}
      onAnimationStart={running ? handleShimmerAnimationStart : undefined}
      className={cn(
        'min-w-0 text-sm leading-relaxed transition-colors',
        oneLine ? 'truncate' : 'whitespace-normal break-words',
        !ownWords && !live && 'line-clamp-2',
        live && besideCall && 'max-w-[72%] shrink-0',
        running
          ? NATIVE_CHAT_LIVE_SHIMMER
          : 'text-chat-foreground-faint group-hover/tool-run:text-chat-foreground'
      )}
    >
      {(ownWords && found) || ownWords || sentence}
    </span>
  )
}
