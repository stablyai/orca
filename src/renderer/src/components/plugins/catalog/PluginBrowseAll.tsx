import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronDown } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { uiNumberFormat } from '@/i18n/ui-intl-formatters'
import { Button } from '../../ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { PluginListGroup } from '../list/PluginListGroup'
import type { usePluginCatalog } from '../state/use-plugin-catalog'
import { scrollingAncestor, PAGE_SIZE, type usePluginBrowseList } from './use-plugin-browse-list'
import {
  CatalogCard,
  CatalogNotice,
  PluginCatalogSourceNotices,
  PluginCompactSkeletons,
  type CatalogCardHandlers
} from './PluginCatalogGroups'
import type { PluginCatalogSort } from './plugin-catalog-highlights'

function isSort(value: string): value is PluginCatalogSort {
  return value === 'popular' || value === 'newest' || value === 'name'
}

/** Pages in more rows as the end of the list nears, so 1,000 plugins never mount at once. */
function usePagingSentinel(
  more: () => void,
  active: boolean
): React.RefObject<HTMLDivElement | null> {
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const sentinel = sentinelRef.current
    if (!sentinel || !active || typeof IntersectionObserver === 'undefined') {
      return
    }
    // Why a margin: the next page mounts before the reader reaches the end, so scrolling never stalls.
    const observer = new IntersectionObserver(
      (records) => {
        if (records.some((record) => record.isIntersecting)) {
          more()
        }
      },
      // Why the scroller as root: a margin on the default (window) root is clipped by the pane.
      { root: scrollingAncestor(sentinel), rootMargin: '600px 0px' }
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [active, more])
  return sentinelRef
}

export function PluginBrowseAll({
  browse,
  catalog,
  cardHandlers,
  openSources
}: {
  browse: ReturnType<typeof usePluginBrowseList>
  catalog: ReturnType<typeof usePluginCatalog>
  cardHandlers: CatalogCardHandlers
  openSources: () => void
}): React.JSX.Element {
  const { title, rows, sort, setSort, ref, listKey, recallLoaded, rememberLoaded } = browse
  const [page, setPage] = useState(recallLoaded)
  if (page.listKey !== listKey) {
    setPage({ listKey, shown: PAGE_SIZE })
  }
  const shown = page.listKey === listKey ? page.shown : PAGE_SIZE
  const more = useCallback(() => {
    const next = { listKey, shown: shown + PAGE_SIZE }
    rememberLoaded(next)
    setPage(next)
  }, [listKey, shown, rememberLoaded])
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const failed = catalog.error && catalog.sources.length === 0
  const sentinelRef = usePagingSentinel(more, !failed && !catalog.loading && shown < rows.length)
  if (failed) {
    return (
      <PluginListGroup
        title={t('auto.components.settings.PluginManager.catalogLoading', 'Catalog')}
        showHeading={false}
        notice={
          <CatalogNotice
            tone="error"
            title={t(
              'auto.components.settings.PluginManager.catalogFailedTitle',
              'Couldn’t load the plugin catalog.'
            )}
            body={t(
              'auto.components.settings.PluginManager.catalogFailedBody',
              'Your installed plugins keep working.'
            )}
            actions={
              <Button variant="ghost" size="xs" onClick={() => void catalog.loadMarketplaceData()}>
                {t('auto.components.settings.PluginManager.retry', 'Retry')}
              </Button>
            }
          />
        }
      />
    )
  }
  const count = uiNumberFormat({}, intlLocale).format(rows.length)
  const sortLabel = t('auto.components.plugins.PluginBrowseAll.sortLabel', 'Sort plugins')
  const hidden = rows.length - shown
  return (
    <div ref={ref}>
      <PluginListGroup
        group="browse"
        layout="compact"
        title={title}
        leading={
          browse.highlight ? (
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                browse.showEverything()
                // Why: this button unmounts with the view; keep keyboard focus on the list's sort.
                requestAnimationFrame(() =>
                  ref.current?.querySelector<HTMLElement>('[role="combobox"]')?.focus()
                )
              }}
            >
              <ArrowLeft />
              {t('auto.components.plugins.PluginBrowseAll.showEverything', 'All plugins')}
            </Button>
          ) : undefined
        }
        detail={catalog.loading ? undefined : <span className="tabular-nums">{count}</span>}
        aside={
          <Select value={sort} onValueChange={(value) => isSort(value) && setSort(value)}>
            <SelectTrigger size="xs" aria-label={sortLabel} className="-my-1">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" align="end">
              <SelectItem value="popular">
                {t('auto.components.plugins.PluginBrowseAll.sortPopular', 'Most installed')}
              </SelectItem>
              <SelectItem value="newest">
                {t('auto.components.plugins.PluginBrowseAll.sortNewest', 'Newest')}
              </SelectItem>
              <SelectItem value="name">
                {t('auto.components.plugins.PluginBrowseAll.sortName', 'Name')}
              </SelectItem>
            </SelectContent>
          </Select>
        }
        notice={
          catalog.loading ? undefined : (
            <div className="mb-3 empty:hidden">
              <PluginCatalogSourceNotices catalog={catalog} openSources={openSources} />
            </div>
          )
        }
      >
        {catalog.loading ? (
          <PluginCompactSkeletons />
        ) : (
          rows
            .slice(0, shown)
            .map((entry) => (
              <CatalogCard
                key={`${entry.listing?.marketplaceSourceId ?? 'local'}:${entry.pluginKey}`}
                entry={entry}
                handlers={cardHandlers}
                variant="compact"
              />
            ))
        )}
      </PluginListGroup>
      {!catalog.loading && hidden > 0 ? (
        <>
          <div ref={sentinelRef} aria-hidden="true" />
          <Button variant="outline" size="sm" className="mt-3 w-full" onClick={more}>
            {t('auto.components.plugins.PluginBrowseAll.showMore', 'Show more · {{value0}} left', {
              value0: uiNumberFormat({}, intlLocale).format(hidden)
            })}
            <ChevronDown />
          </Button>
        </>
      ) : null}
    </div>
  )
}
