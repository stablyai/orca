import { createContext, useCallback, useMemo, useSyncExternalStore } from 'react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { subscribeWorkItemDetailsCache, workItemDetailsCache } from './work-item-details-cache'

export type FailedDetailsReread = {
  /** The shown details are older than a read that failed. */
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

function failedRereadCount(key: string | null): number {
  const entry = key ? workItemDetailsCache.get(key) : undefined
  return entry?.details ? (entry.failedReads ?? 0) : 0
}

function isRereading(key: string | null): boolean {
  const entry = key ? workItemDetailsCache.get(key) : undefined
  return Boolean(entry?.pending || entry?.rereadOwed)
}

export function useFailedDetailsReread(detailsCacheKey: string | null): FailedDetailsReread {
  const count = useSyncExternalStore(
    subscribeWorkItemDetailsCache,
    useCallback(() => failedRereadCount(detailsCacheKey), [detailsCacheKey])
  )
  const rereading = useSyncExternalStore(
    subscribeWorkItemDetailsCache,
    useCallback(() => isRereading(detailsCacheKey), [detailsCacheKey])
  )
  return useMemo(
    () => ({
      failed: count > 0,
      failedAgain: count > 1,
      retrying: count > 0 && rereading,
      failedNow: () => failedRereadCount(detailsCacheKey) > 0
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

export function FailedDetailsRereadNotice({
  reread,
  className,
  onRetry
}: {
  reread: FailedDetailsReread
  className: string
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const message = reread.retrying
    ? t('auto.components.right.sidebar.ChecksPanel.71026ca2cb', 'Refreshing…')
    : reread.failedAgain
      ? t(
          'auto.components.GitHubItemDialog.stillCannotRefresh',
          "Still couldn't refresh from GitHub. Showing the last known status."
        )
      : failedRereadMessage(t)
  return (
    // Mounted while empty, so a screen reader hears the first failure too.
    <div
      className={
        reread.failed
          ? cn('flex shrink-0 items-center gap-2 border-b border-border/60 text-[12px]', className)
          : 'sr-only'
      }
    >
      <span role="status" className="min-w-0 flex-1 text-muted-foreground wrap-anywhere">
        {reread.failed ? message : null}
      </span>
      {reread.failed ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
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
