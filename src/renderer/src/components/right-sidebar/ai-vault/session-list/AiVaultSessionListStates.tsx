import type { ReactNode } from 'react'
import { ArchiveRestore, Bookmark, LoaderCircle, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { AiVaultBookmarkStatus } from '../../../../../../shared/ai-vault/bookmarks/ai-vault-bookmark-store'

export type AiVaultBookmarkListSummary = {
  count: number
  status: AiVaultBookmarkStatus
  /** Bookmarked sessions the scan found, before the search and filters narrow them. */
  found: number
  retry: () => void
}

export function SessionLoadingState({
  showLabel = true
}: {
  showLabel?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="px-3 py-3" aria-busy="true">
      {showLabel ? (
        <div className="mb-3 flex items-center gap-2 text-[11px] text-muted-foreground">
          <LoaderCircle className="size-3.5 shrink-0 animate-spin" />
          <span>
            {t(
              'auto.components.right.sidebar.AiVaultPanelControls.scanningSessions',
              'Scanning sessions'
            )}
          </span>
        </div>
      ) : null}
      <div className="space-y-3">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="flex items-start gap-2">
            <div className="mt-1 size-4 rounded-full bg-sidebar-accent" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="h-3 w-4/5 rounded-sm bg-sidebar-accent" />
              <div className="h-2.5 w-3/5 rounded-sm bg-sidebar-accent/75" />
              <div className="h-2.5 w-2/5 rounded-sm bg-sidebar-accent/60" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export function EmptyState({
  title,
  description,
  icon: Icon = ArchiveRestore,
  action
}: {
  title: string
  description?: string
  icon?: LucideIcon
  action?: ReactNode
}): React.JSX.Element {
  return (
    <div className="flex h-full flex-col items-center justify-center px-4 text-center text-muted-foreground">
      <Icon className="mb-3 size-7 opacity-50" />
      <p className="text-sm font-medium">{title}</p>
      {description ? <p className="mt-1 max-w-56 text-xs">{description}</p> : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  )
}

/** What the list shows before or instead of rows. */
export function SessionListStates({
  loading,
  scopePending,
  sessionsCount,
  filteredSessionsCount,
  noAgentsSelected,
  error,
  showScanLabel
}: {
  loading: boolean
  scopePending: boolean
  sessionsCount: number
  filteredSessionsCount: number
  noAgentsSelected: boolean
  error: string | null
  showScanLabel: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {(loading && sessionsCount === 0) ||
      (scopePending && filteredSessionsCount === 0 && !noAgentsSelected) ? (
        <SessionLoadingState showLabel={showScanLabel} />
      ) : null}

      {!loading && sessionsCount === 0 && !error ? (
        <EmptyState
          title={t(
            'auto.components.right.sidebar.AiVaultPanel.noAgentSessionsFound',
            'No agent sessions found'
          )}
        />
      ) : null}

      {sessionsCount > 0 && filteredSessionsCount === 0 && (!scopePending || noAgentsSelected) ? (
        <EmptyState
          title={
            noAgentsSelected
              ? t(
                  'auto.components.right.sidebar.AiVaultPanel.noAgentsSelected',
                  'No agents selected'
                )
              : t(
                  'auto.components.right.sidebar.AiVaultPanel.noSessionsMatchFilters',
                  'No sessions match the current filters'
                )
          }
        />
      ) : null}
    </>
  )
}

/** The Bookmarks scope's own empty states: it teaches bookmarking before there is anything to find. */
export function BookmarkListStates({
  bookmarks,
  listed,
  loading,
  filtered,
  error,
  showScanLabel
}: {
  bookmarks: AiVaultBookmarkListSummary
  listed: boolean
  loading: boolean
  /** A search, the agent filter or another view filter hides the bookmarked sessions found. */
  filtered: boolean
  error: string | null
  showScanLabel: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (bookmarks.status === 'unavailable') {
    return (
      <EmptyState
        icon={Bookmark}
        title={t('aiVault.bookmarks.unavailableTitle', 'Bookmarks need a newer host')}
        description={t(
          'aiVault.bookmarks.unavailableDescription',
          'Update Orca on the computer this client is paired with to bookmark sessions.'
        )}
      />
    )
  }
  if (bookmarks.status === 'error') {
    return (
      <EmptyState
        icon={Bookmark}
        title={t('aiVault.bookmarks.loadFailedTitle', "Couldn't load bookmarks")}
        description={t(
          'aiVault.bookmarks.loadFailedDescription',
          'Check the connection to this host, then try again.'
        )}
        action={
          <Button size="xs" variant="outline" onClick={bookmarks.retry}>
            {t('aiVault.bookmarks.retry', 'Try again')}
          </Button>
        }
      />
    )
  }
  if (bookmarks.status !== 'ready') {
    return <SessionLoadingState showLabel={false} />
  }
  if (bookmarks.count === 0) {
    return (
      <EmptyState
        icon={Bookmark}
        title={t('aiVault.bookmarks.emptyTitle', 'No bookmarked sessions')}
        description={t(
          'aiVault.bookmarks.emptyDescription',
          'Hover a session and click its bookmark to keep it here.'
        )}
      />
    )
  }
  if (listed || error) {
    return null
  }
  if (loading) {
    return <SessionLoadingState showLabel={showScanLabel} />
  }
  if (filtered) {
    return (
      <EmptyState
        title={t(
          'auto.components.right.sidebar.AiVaultPanel.noSessionsMatchFilters',
          'No sessions match the current filters'
        )}
      />
    )
  }
  return (
    <EmptyState
      icon={Bookmark}
      title={t('aiVault.bookmarks.notFoundTitle', 'Bookmarked sessions not found')}
      description={t(
        'aiVault.bookmarks.notFoundDescription',
        'They may be on a host that is offline or filtered out, or deleted.'
      )}
    />
  )
}
