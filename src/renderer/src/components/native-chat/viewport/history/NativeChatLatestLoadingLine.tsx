import { useTranslate } from '@/i18n/use-translate'

/** Drawn over the room below the last row, outside the scroller, so it moves nothing and doesn't fade.
 *  An offscreen question's pill takes that room, so the line steps aside for it. */
export function NativeChatLatestLoadingLine({
  mounted,
  shown
}: {
  /** Before the text, so assistive technology announces it. */
  mounted: boolean
  shown: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!mounted && !shown) {
    return null
  }
  return (
    <div
      role="status"
      data-native-chat-latest-loading=""
      className="native-chat-latest-loading native-chat-transcript-inset pointer-events-none absolute inset-x-0 bottom-[calc(var(--native-chat-end-room)-36px)] py-0! [[data-transcript-controls]:has([data-native-chat-needs-you-island][data-shown=true])_&]:hidden"
    >
      <div className="mx-auto flex h-8 w-full max-w-(--chat-content-max-width) items-center px-[5px] text-sm text-chat-foreground-faint">
        {shown
          ? t('components.native-chat.loadingLatestMessages', 'Loading latest messages…')
          : null}
      </div>
    </div>
  )
}
