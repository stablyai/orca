import { formatNativeChatDuration } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'
import { useSharedNow } from '../../../../hooks/use-now'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'

/** Leaf so the shared 1s clock re-renders only the digits, never the row. */
export function MobileNativeChatElapsed({
  startedAt,
  settledAt,
  counting
}: {
  startedAt: number
  settledAt: number | null
  counting: boolean
}): React.JSX.Element {
  const t = useMobileTranslation()
  const now = useSharedNow(1_000, counting)
  const end = counting ? now : (settledAt ?? now)
  // Keep "3m 21s" together so the wrap point doesn't move as it ticks.
  return (
    <>{formatNativeChatDuration(Math.max(0, (end - startedAt) / 1000), t).replace(/ /g, ' ')}</>
  )
}
