import { useId } from 'react'
import { cn } from '@/lib/class-names'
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
    'sentinelRef' | 'isAutoLoadEnabled' | 'loadFailed' | 'loadEarlierManually' | 'manualPages'
  >
  loadingEarlier: boolean
  /** The newest-messages line shows; only one wait shows at a time. */
  quiet?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const showsLabel = useNativeChatDelayedFlag(loadingEarlier && !quiet, LOADING_LABEL_DELAY_MS, {
    lingerMs: LOADING_LABEL_LINGER_MS
  })
  const { sentinelRef, loadFailed, loadEarlierManually, isAutoLoadEnabled, manualPages } =
    olderHistory
  const statusId = useId()
  const busy = loadingEarlier || isAutoLoadEnabled
  const failed = loadFailed && !loadingEarlier
  const showButton = !isAutoLoadEnabled || manualPages !== null
  let status: string | null = null
  if (failed) {
    status = t('components.native-chat.loadEarlierFailed', "Couldn't load earlier messages.")
  } else if (busy) {
    if (showsLabel && !quiet) {
      status = showButton
        ? t('components.native-chat.loadingEarlier', 'Loading…')
        : t('components.native-chat.loadingEarlierMessages', 'Loading earlier messages…')
    }
  } else if (manualPages === 0) {
    status = t('components.native-chat.noEarlierAdded', 'No earlier messages added.')
  } else if (manualPages !== null) {
    status = t('components.native-chat.historyPagesChecked', '{{count}} pages checked', {
      count: manualPages,
      defaultValue_one: '{{count}} page checked'
    })
  }

  return (
    // Stay out of flow so adding or removing the history row cannot shift the transcript.
    <div
      ref={sentinelRef}
      data-native-chat-older-history=""
      className={cn(
        'absolute inset-x-0 top-0 flex h-10 items-center justify-center px-3 text-xs',
        failed ? 'gap-2' : 'flex-col'
      )}
    >
      <span
        id={statusId}
        role={failed ? 'alert' : 'status'}
        aria-live={failed ? 'assertive' : 'polite'}
        className={cn(
          'max-w-full truncate',
          failed ? 'min-w-0 text-destructive' : 'text-chat-foreground-faint',
          !failed && showButton && 'h-4'
        )}
      >
        {status}
      </span>
      {showButton && (
        <Button
          variant={failed ? 'outline' : 'ghost-inset'}
          size="xs"
          aria-describedby={statusId}
          aria-disabled={busy || undefined}
          onClick={busy ? undefined : loadEarlierManually}
        >
          {failed
            ? t('components.native-chat.loadEarlierRetry', 'Retry')
            : t('components.native-chat.loadEarlier', 'Load earlier messages')}
        </Button>
      )}
    </div>
  )
}
