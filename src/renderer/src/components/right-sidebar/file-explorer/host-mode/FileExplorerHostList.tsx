import React, { useDeferredValue, useLayoutEffect, useMemo, useState } from 'react'
import { ChevronsDown, CornerLeftUp, Folder, Link } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { uiNumberFormat } from '@/i18n/ui-intl-formatters'
import { cn } from '@/lib/class-names'
import { getFileTypeIcon } from '@/lib/file-icons/file-type-icons'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import type { DirEntry } from '../../../../../../shared/file-listing/directory-entry'
import { FileExplorerTreeStatus } from '../tree/FileExplorerTreeStatus'
import { isRemoteFileBrowserFilterQueryTooLarge } from '../../../sidebar/host-path-browser/remote-file-browser-entry-actions'
import { filterHostEntries } from './file-explorer-host-mode'
import type { FileExplorerHostMode } from './use-file-explorer-host-mode'

const ROW_CLASS =
  'flex w-full items-center gap-1 rounded-sm px-2 py-1 text-left text-xs transition-colors hover:bg-accent hover:text-foreground'

function HostEntryIcon({ entry }: { entry: DirEntry }): React.JSX.Element {
  if (entry.isDirectory) {
    return <Folder className="size-3 shrink-0 text-muted-foreground" />
  }
  if (entry.isSymlink) {
    return <Link className="size-3 shrink-0 text-muted-foreground" />
  }
  return React.createElement(getFileTypeIcon(entry.name), {
    className: 'size-3 shrink-0 text-muted-foreground'
  })
}

export function FileExplorerHostList({
  hostMode,
  showDotfiles
}: {
  hostMode: FileExplorerHostMode
  showDotfiles: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const counts = uiNumberFormat({}, useIntlLocale())
  const { browser, filterQuery } = hostMode
  const deferredQuery = useDeferredValue(filterQuery)
  const listingEntries = browser.listing?.entries
  const entries = useMemo(
    () => (listingEntries ? filterHostEntries(listingEntries, deferredQuery, showDotfiles) : []),
    [listingEntries, deferredQuery, showDotfiles]
  )
  // Why: state, not a ref, so the virtualizer observes the scroller once it attaches.
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const resolvedPath = browser.listing?.resolvedPath ?? null
  // Why: an oversized filter matches nothing, so no page could add a row.
  const hasMore =
    browser.listing?.hasMore === true && !isRemoteFileBrowserFilterQueryTooLarge(deferredQuery)
  // Why: a new folder or filter starts at the top; reloading the same folder (refresh, a failed
  // navigation) keeps the user's place. Refresh reloads only the first page of a paged folder, so
  // a place past it ends at that page's last row.
  useLayoutEffect(() => {
    if (scrollElement) {
      scrollElement.scrollTo({ top: 0 })
    }
  }, [scrollElement, resolvedPath, deferredQuery])
  const status = (
    <FileExplorerTreeStatus
      isLoading={browser.showLoading && !browser.listing}
      error={browser.error}
      isEmpty={browser.listing !== null && entries.length === 0}
      emptyMessage={
        // Why: a paged reply was filtered by the host, so an empty one is a miss, not an empty folder.
        deferredQuery.trim() && (listingEntries?.length || browser.listing?.hasMore !== undefined)
          ? isRemoteFileBrowserFilterQueryTooLarge(deferredQuery)
            ? t(
                'auto.components.sidebar.RemoteFileBrowser.largeInputNoMatches',
                'No matches for this long input'
              )
            : t(
                'auto.components.sidebar.RemoteFileBrowser.00c4235c10',
                "No matches for '{{value0}}'",
                {
                  value0: deferredQuery
                }
              )
          : undefined
      }
      scopedToFolder
    />
  )
  return (
    <div
      className={cn(
        'min-h-0 flex-1 overflow-y-auto scrollbar-sleek px-1 py-1 transition-opacity duration-150 motion-reduce:transition-none',
        // Why: a slow (SSH) navigation dims the folder still on screen instead of freezing silently.
        browser.showLoading && browser.listing && 'opacity-60'
      )}
      ref={setScrollElement}
      data-file-explorer-host-list=""
      // Why: tree shortcuts (Delete, rename, paste) act on the hidden tree's selection.
      data-ignore-file-explorer-keys="true"
    >
      {browser.canNavigateUp ? (
        <button type="button" className={ROW_CLASS} onClick={browser.navigateUp}>
          <CornerLeftUp className="size-3 shrink-0 text-muted-foreground" />
          <span className="truncate">
            {t('fileExplorer.host.parentDirectory', 'Parent directory')}
          </span>
        </button>
      ) : null}
      {browser.error !== null || !browser.listing || (entries.length === 0 && !hasMore) ? (
        <div className="h-full">{status}</div>
      ) : (
        // Why: host folders like /usr/lib hold tens of thousands of entries; only the viewport mounts.
        <VirtualizedList
          rows={entries}
          scrollElement={scrollElement}
          getRowKey={(entry) => entry.name}
          renderRow={(entry) => (
            <button
              key={entry.name}
              type="button"
              className={ROW_CLASS}
              title={entry.name}
              onClick={() => browser.activateEntry(entry)}
            >
              <HostEntryIcon entry={entry} />
              <span className="truncate">{entry.name}</span>
            </button>
          )}
        />
      )}
      {hasMore && browser.listing ? (
        <button
          type="button"
          className={ROW_CLASS}
          disabled={browser.loading}
          onClick={browser.loadMore}
          data-file-explorer-host-load-more=""
        >
          <ChevronsDown className="size-3 shrink-0 text-muted-foreground" />
          <span className="truncate">{t('fileExplorer.host.loadMore', 'Load more')}</span>
          <span className="ml-auto shrink-0 text-muted-foreground">
            {t('fileExplorer.host.loadedOfTotal', '{{loaded}} of {{total}}', {
              loaded: counts.format(browser.listing.entries.length),
              total: counts.format(browser.listing.total ?? 0)
            })}
          </span>
        </button>
      ) : null}
    </div>
  )
}
