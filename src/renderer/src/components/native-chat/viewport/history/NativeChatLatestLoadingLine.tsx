import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'

/** A row under the last message. It keeps its height before the text shows, so the text moves nothing. */
export function NativeChatLatestLoadingLine({
  waiting,
  selecting,
  shown
}: {
  waiting: boolean
  /** Closing the row would move selected text, so it stays until the selection clears. */
  selecting: boolean
  shown: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const [held, setHeld] = useState(waiting)
  const holds = waiting || (held && selecting)
  if (held !== holds) {
    setHeld(holds)
  }
  if (!holds) {
    return null
  }
  return (
    <div
      role="status"
      data-native-chat-latest-loading=""
      data-native-chat-find-skip
      className="flex h-7 shrink-0 select-none items-center text-sm text-chat-foreground-faint"
    >
      {waiting && shown
        ? t('components.native-chat.loadingLatestMessages', 'Loading latest messages…')
        : null}
    </div>
  )
}
