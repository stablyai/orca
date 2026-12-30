import { useTranslate } from '@/i18n/use-translate'
import { useNativeChatDelayedFlag } from '../use-native-chat-delayed-flag'
import type { NativeChatCatchUp } from './native-chat-catch-up'

/** Newest rows that land quickly should not flash a line. */
const LATEST_LINE_DELAY_MS = 400

/** Drawn over the room below the last row, outside the scroller, so it moves nothing and doesn't fade.
 *  An offscreen question's pill takes that room, so the line steps aside for it. */
export function NativeChatLatestLoadingLine({
  isVisible,
  catchUp,
  rowCount,
  loadingEarlier,
  reading
}: {
  isVisible: boolean
  catchUp: NativeChatCatchUp
  rowCount: number
  /** The earlier-messages label shows then; only one wait shows at a time. */
  loadingEarlier: boolean
  /** The reader scrolled up or is selecting. */
  reading: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const waits = isVisible && catchUp === 'waiting' && rowCount > 0 && !loadingEarlier && !reading
  const shown = useNativeChatDelayedFlag(waits, LATEST_LINE_DELAY_MS)
  if (!waits) {
    return null
  }
  return (
    <div
      role="status"
      data-native-chat-latest-loading=""
      className="native-chat-latest-loading native-chat-transcript-inset pointer-events-none absolute inset-x-0 bottom-[calc(var(--native-chat-end-room)-30px)] py-0! [[data-transcript-controls]:has([data-native-chat-needs-you-island][data-shown=true])_&]:hidden"
    >
      <div className="mx-auto flex h-8 w-full max-w-(--chat-content-max-width) items-center px-[5px] text-sm text-chat-foreground-faint">
        {shown
          ? t('components.native-chat.loadingLatestMessages', 'Loading latest messages…')
          : null}
      </div>
    </div>
  )
}
