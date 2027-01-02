import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

/** Drawn in the free room below the last row: it scrolls with the rows and takes no height, so it moves nothing.
 *  An offscreen question's pill takes that room, so the line steps aside for it. */
export function NativeChatLatestLoadingLine({
  mounted,
  shown,
  inSheet
}: {
  /** Before the text, so assistive technology announces it. */
  mounted: boolean
  shown: boolean
  /** A subagent's sheet has less room below its last row. */
  inSheet: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!mounted && !shown) {
    return null
  }
  return (
    <div
      role="status"
      data-native-chat-latest-loading=""
      data-native-chat-find-skip
      className="pointer-events-none relative z-1 mx-auto h-0 w-full max-w-(--chat-content-max-width) select-none text-sm text-chat-foreground-faint [[data-transcript-controls]:has([data-native-chat-needs-you-island][data-shown=true])_&]:hidden"
    >
      {shown ? (
        <div
          className={cn(
            'absolute inset-x-[5px] truncate',
            // Midway to the message box, or to the worker chip, which stands a little closer.
            inSheet
              ? 'top-1'
              : 'top-[calc(--spacing(2.5)-min(--spacing(1),var(--native-chat-worker-chip-room,0px)))]'
          )}
        >
          {t('components.native-chat.loadingLatestMessages', 'Loading latest messages…')}
        </div>
      ) : null}
    </div>
  )
}
