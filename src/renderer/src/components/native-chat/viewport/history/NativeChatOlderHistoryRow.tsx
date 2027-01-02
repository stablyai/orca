import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useNativeChatDelayedFlag } from '../use-native-chat-delayed-flag'
import type { NativeChatOlderHistoryAutoload } from './use-native-chat-older-history-autoload'

/** Pages that land quickly (local reads) should not flash a label. */
const LOADING_LABEL_DELAY_MS = 200
/** One label spans the pages of a fill instead of blinking between them. */
const LOADING_LABEL_LINGER_MS = 300

/** Keep the sentinel directly under the positioned scroller; offer manual loading only after auto-loading stops. */
export function NativeChatOlderHistoryRow({
  olderHistory,
  loadingEarlier,
  quiet = false
}: {
  olderHistory: Pick<
    NativeChatOlderHistoryAutoload,
    'sentinelRef' | 'isAutoLoadEnabled' | 'loadFailed' | 'loadEarlierManually'
  >
  loadingEarlier: boolean
  /** The newest-messages line shows; only one wait shows at a time. */
  quiet?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const showsLabel = useNativeChatDelayedFlag(loadingEarlier && !quiet, LOADING_LABEL_DELAY_MS, {
    lingerMs: quiet ? 0 : LOADING_LABEL_LINGER_MS
  })
  const { sentinelRef, loadFailed, loadEarlierManually, isAutoLoadEnabled } = olderHistory
  return (
    // Stay out of flow so adding or removing the history row cannot shift the transcript.
    <div
      ref={sentinelRef}
      data-native-chat-older-history=""
      className="absolute inset-x-0 top-0 flex h-10 items-center justify-center"
    >
      {loadFailed && !loadingEarlier ? (
        <span className="flex max-w-full min-w-0 items-center gap-2 px-3 text-xs">
          <span role="alert" className="min-w-0 truncate text-destructive">
            {t('components.native-chat.loadEarlierFailed', "Couldn't load earlier messages.")}
          </span>
          <Button variant="outline" size="xs" className="shrink-0" onClick={loadEarlierManually}>
            {t('components.native-chat.loadEarlierRetry', 'Retry')}
          </Button>
        </span>
      ) : isAutoLoadEnabled ? (
        <span role="status" aria-live="polite" className="text-xs text-chat-foreground-faint">
          {showsLabel
            ? t('components.native-chat.loadingEarlierMessages', 'Loading earlier messages…')
            : null}
        </span>
      ) : (
        <Button variant="ghost" size="xs" onClick={loadEarlierManually} disabled={loadingEarlier}>
          {loadingEarlier
            ? t('components.native-chat.loadingEarlier', 'Loading…')
            : t('components.native-chat.loadEarlier', 'Load earlier messages')}
        </Button>
      )}
    </div>
  )
}
