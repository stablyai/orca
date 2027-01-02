import { createContext, useCallback, useId, useMemo, useSyncExternalStore } from 'react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  subscribeWorkItemDetailsCache,
  workItemDetailsCache,
  type WorkItemDetailsCacheEntry
} from '@/lib/work-items/github/work-item-details-cache'

export type FailedDetailsReread = {
  /** No read has worked since one failed. */
  failed: boolean
  failedAgain: boolean
  retrying: boolean
  /** The live answer, for a write that waited on a confirmation. */
  failedNow: () => boolean
}

export const FailedDetailsRereadContext = createContext<FailedDetailsReread>({
  failed: false,
  failedAgain: false,
  retrying: false,
  failedNow: () => false
})

function readEntry(key: string | null): WorkItemDetailsCacheEntry | undefined {
  return key ? workItemDetailsCache.get(key) : undefined
}

export function useFailedDetailsReread(detailsCacheKey: string | null): FailedDetailsReread {
  const entry = useSyncExternalStore(
    subscribeWorkItemDetailsCache,
    useCallback(() => readEntry(detailsCacheKey), [detailsCacheKey])
  )
  const count = entry?.failedReads ?? 0
  const rereading = Boolean(entry?.pending || entry?.rereadOwed)
  return useMemo(
    () => ({
      failed: count > 0,
      failedAgain: count > 1,
      retrying: count > 0 && rereading,
      failedNow: () => Boolean(readEntry(detailsCacheKey)?.failedReads)
    }),
    [count, rereading, detailsCacheKey]
  )
}

export function failedRereadMessage(t: Translate = translate): string {
  return t(
    'auto.components.right.sidebar.github.refresh.error.copy.d9dd7c6687',
    "Couldn't refresh from GitHub. Showing the last known status."
  )
}

/** Retry goes away when it worked; the box it stood in stays and keeps the keyboard's place. */
const leaveFocusInNotice = (button: HTMLButtonElement) => (): void => {
  if (document.activeElement === button) {
    button.parentElement?.focus()
  }
}

export function FailedDetailsRereadNotice({
  reread,
  className,
  onRetry,
  failedMessage,
  reason,
  action
}: {
  reread: Pick<FailedDetailsReread, 'failed' | 'failedAgain' | 'retrying'>
  className: string
  onRetry: () => void
  failedMessage?: string
  /** The longer explanation, on hover and read out with the message. */
  reason?: string
  action?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const reasonId = useId()
  const shownReason = reread.failed && !reread.retrying ? reason : undefined
  const message = reread.retrying
    ? t('auto.components.right.sidebar.ChecksPanel.71026ca2cb', 'Refreshing…')
    : reread.failedAgain
      ? t(
          'auto.components.GitHubItemDialog.stillCannotRefresh',
          "Still couldn't refresh from GitHub. Showing the last known status."
        )
      : (failedMessage ?? failedRereadMessage(t))
  return (
    // Mounted while empty, so a screen reader hears the first failure too.
    <div
      tabIndex={-1}
      className={
        reread.failed
          ? cn('flex shrink-0 items-center gap-2 border-border/60 text-[12px]', className)
          : 'sr-only'
      }
    >
      <span
        role="status"
        aria-describedby={shownReason ? reasonId : undefined}
        className="min-w-0 flex-1 text-muted-foreground wrap-anywhere"
      >
        {reread.failed ? <span title={shownReason}>{message}</span> : null}
      </span>
      {shownReason ? (
        <span id={reasonId} hidden>
          {shownReason}
        </span>
      ) : null}
      {reread.failed ? action : null}
      {reread.failed ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          ref={leaveFocusInNotice}
          aria-busy={reread.retrying}
          onClick={() => {
            if (!reread.retrying) {
              onRetry()
            }
          }}
        >
          {reread.retrying ? <LoadingSpinner className="size-3" /> : null}
          {t('common.retry', 'Retry')}
        </Button>
      ) : null}
    </div>
  )
}
