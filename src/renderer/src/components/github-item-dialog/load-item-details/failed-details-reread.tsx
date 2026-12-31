import { createContext, useCallback, useMemo, useSyncExternalStore } from 'react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import {
  keepOwnPRState,
  subscribeWorkItemDetailsCache,
  workItemDetailsCache,
  type WorkItemDetailsCacheEntry
} from './work-item-details-cache'

export type FailedDetailsReread = {
  /** The shown details are older than a read that failed. */
  failed: boolean
  failedAgain: boolean
  retrying: boolean
  /** The live answer, for a write that waited on a confirmation. */
  failedNow: () => boolean
  ownChange?: WorkItemDetailsCacheEntry['ownChange']
  /** `refused` puts back the own change from before this one. */
  keepState: (state: GitHubWorkItem['state'], refused?: boolean) => void
}

export const FailedDetailsRereadContext = createContext<FailedDetailsReread>({
  failed: false,
  failedAgain: false,
  retrying: false,
  failedNow: () => false,
  keepState: () => {}
})

/** GitHub cannot undo a merge; after a failed read, a newer list row knows more than the details. */
export function newestPRState(
  row: Pick<GitHubWorkItem, 'state' | 'updatedAt'>,
  details: Pick<GitHubWorkItem, 'state' | 'updatedAt'>,
  { failed, ownChange = details }: FailedDetailsReread
): GitHubWorkItem['state'] {
  const known = failed ? ownChange : details
  const rowIsNewer = failed && Date.parse(row.updatedAt) > Date.parse(known.updatedAt)
  return row.state === 'merged' || rowIsNewer ? row.state : known.state
}

function readEntry(key: string | null): WorkItemDetailsCacheEntry | undefined {
  return key ? workItemDetailsCache.get(key) : undefined
}

function failedRereadCount(entry: WorkItemDetailsCacheEntry | undefined): number {
  return entry?.details ? (entry.failedReads ?? 0) : 0
}

export function useFailedDetailsReread(detailsCacheKey: string | null): FailedDetailsReread {
  const entry = useSyncExternalStore(
    subscribeWorkItemDetailsCache,
    useCallback(() => readEntry(detailsCacheKey), [detailsCacheKey])
  )
  const count = failedRereadCount(entry)
  const rereading = Boolean(entry?.pending || entry?.rereadOwed)
  const ownChange = entry?.ownChange
  return useMemo(
    () => ({
      failed: count > 0,
      failedAgain: count > 1,
      retrying: count > 0 && rereading,
      failedNow: () => failedRereadCount(readEntry(detailsCacheKey)) > 0,
      ownChange,
      keepState: (state, refused) =>
        keepOwnPRState(
          detailsCacheKey,
          refused ? ownChange : { state, updatedAt: new Date().toISOString() }
        )
    }),
    [count, rereading, ownChange, detailsCacheKey]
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
      tabIndex={-1}
      className={
        reread.failed
          ? cn('flex shrink-0 items-center gap-2 border-border/60 text-[12px]', className)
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
