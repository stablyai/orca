import { useCallback, useEffect, useRef, useState } from 'react'
import type { PluginMarketplaceHostListing } from '../../../../../preload/api/plugins/plugin-host-api'
import { useNow } from '@/lib/window-activity/use-now'
import { useIntlLocale, type Translate } from '@/i18n/use-translate'
import { usePluginInstallCountsStore } from '@/store/plugins/installation/plugin-install-counts'
import type { PluginListEntry } from '../list/plugin-list-entries'
import { pluginFilterKinds, type PluginListFilter } from '../list/plugin-list-filter'
import { pluginCategoryLabel } from '../list/plugin-category-label'
import {
  isNewPlugin,
  isPopularTool,
  THEME_KINDS,
  sortCatalogEntries,
  type PluginCatalogSort,
  type PluginHighlightView
} from './plugin-catalog-highlights'

const PAGE_SIZE = 30

/** The nearest ancestor that scrolls vertically, or null when the page itself scrolls. */
export function scrollingAncestor(element: HTMLElement): HTMLElement | null {
  let scroller = element.parentElement
  while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) {
    scroller = scroller.parentElement
  }
  return scroller
}

/** Scrolls only the nearest scrolling ancestor; scrollIntoView would also move the app shell. */
function scrollToTopOfScroller(element: HTMLElement): void {
  const scroller = scrollingAncestor(element)
  if (!scroller) {
    return
  }
  const offset = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top
  const toolbarHeight = Number.parseFloat(scroller.style.scrollPaddingTop) || 0
  scroller.scrollTo({ top: scroller.scrollTop + offset - toolbarHeight - 8, behavior: 'smooth' })
}

type LoadedRows = { listKey: string; shown: number }

/**
 * How many rows are mounted. Called by the list, not the manager, so a page step leaves the manager
 * and its card props alone; the manager remembers it so Back can focus the original row.
 */
export function usePluginBrowsePaging({
  listKey,
  recallLoaded,
  rememberLoaded
}: Pick<ReturnType<typeof usePluginBrowseList>, 'listKey' | 'recallLoaded' | 'rememberLoaded'>): {
  shown: number
  more: () => void
} {
  const [page, setPage] = useState(recallLoaded)
  if (page.listKey !== listKey) {
    setPage({ listKey, shown: PAGE_SIZE })
  }
  // Why a new identity per page: the sentinel observes again, so a page that still ends in view loads the next.
  const more = useCallback(() => {
    const next = { listKey, shown: page.shown + PAGE_SIZE }
    rememberLoaded(next)
    setPage(next)
  }, [listKey, page.shown, rememberLoaded])
  return { shown: page.shown, more }
}

/** All plugins' rows, order, title and the storefront's "See all" jumps into it. */
export function usePluginBrowseList({
  candidates,
  listings,
  query,
  listFilter,
  setListFilter,
  filter,
  orcaVersion,
  t
}: {
  /** Catalog plugins that pass search and filters, installed or not. */
  candidates: readonly PluginListEntry[]
  listings: readonly PluginMarketplaceHostListing[]
  query: string
  listFilter: PluginListFilter
  setListFilter: (filter: PluginListFilter) => void
  /** Changes whenever the visible set does, so paging starts over. */
  filter: string
  orcaVersion: string | null
  t: Translate
}): {
  rows: PluginListEntry[]
  sort: PluginCatalogSort
  setSort: (sort: PluginCatalogSort) => void
  title: string
  listKey: string
  recallLoaded: () => LoadedRows
  rememberLoaded: (loaded: LoadedRows) => void
  ref: React.RefObject<HTMLDivElement | null>
  /** The storefront row whose See all is open, narrowing the list to that row's plugins. */
  highlight: PluginHighlightView | null
  seeAll: (highlight: PluginHighlightView) => void
  seeThemes: () => void
  showEverything: () => void
} {
  const [sort, setSort] = useState<PluginCatalogSort>('popular')
  // Why keyed: changing tab, search or chips is leaving a See all view, so it ends on its own.
  const viewKey = JSON.stringify([
    filter,
    query,
    [...listFilter.categories],
    [...listFilter.sourceIds]
  ])
  const [view, setView] = useState<{
    key: string
    highlight: PluginHighlightView
    /** What Popular could chart as its See all opened, so one installed from there keeps its place. */
    popularKeys: ReadonlySet<string>
  } | null>(null)
  if (view !== null && view.key !== viewKey) {
    setView(null)
  }
  const highlight = view?.key === viewKey ? view.highlight : null
  // Remember loaded pages across detail navigation so Back can focus the original row.
  const listKey = JSON.stringify([
    filter,
    query,
    [...listFilter.categories],
    [...listFilter.sourceIds],
    sort,
    highlight
  ])
  const loadedRef = useRef<LoadedRows>({ listKey, shown: PAGE_SIZE })
  // Why here: Installed unmounts the list, and coming back from it starts paging over.
  useEffect(() => {
    loadedRef.current = { listKey, shown: PAGE_SIZE }
  }, [listKey])
  const rememberLoaded = useCallback((loaded: LoadedRows) => {
    loadedRef.current = loaded
  }, [])
  const ref = useRef<HTMLDivElement | null>(null)
  const [scrollRequest, setScrollRequest] = useState(0)
  const intlLocale = useIntlLocale()
  const installCounts = usePluginInstallCountsStore((state) => state.counts)
  const now = useNow(60_000)
  useEffect(() => {
    if (scrollRequest > 0 && ref.current) {
      ref.current.querySelector<HTMLElement>('[role="combobox"]')?.focus({ preventScroll: true })
      scrollToTopOfScroller(ref.current)
    }
  }, [scrollRequest])
  const catalogOrder = new Map(
    listings.map((listing, index) => [`${listing.marketplaceSourceId}:${listing.pluginKey}`, index])
  )
  const rows = sortCatalogEntries(
    highlight === 'new'
      ? candidates.filter((entry) => isNewPlugin(entry, now))
      : highlight === 'popular'
        ? candidates.filter((entry) => view?.popularKeys.has(entry.pluginKey))
        : candidates,
    sort,
    {
      installCounts,
      // Why none for Popular: the chart doesn't rank ties by catalog, and its See all keeps its order.
      catalogRank: (entry) =>
        highlight === 'popular'
          ? 0
          : (catalogOrder.get(`${entry.listing?.marketplaceSourceId}:${entry.pluginKey}`) ??
            Number.MAX_SAFE_INTEGER),
      now,
      locale: intlLocale
    }
  )
  const categoryTitle = [...listFilter.categories]
    .map((kind) => pluginCategoryLabel(kind, t))
    .join(' · ')
  const title = query
    ? t('auto.components.settings.PluginManager.results', 'Results')
    : highlight === 'new'
      ? t('auto.components.plugins.PluginCatalogHighlights.newThisWeek', 'New this week')
      : highlight === 'popular'
        ? t('auto.components.plugins.PluginCatalogHighlights.popular', 'Popular')
        : categoryTitle || t('auto.components.settings.PluginManager.allPlugins', 'All plugins')
  return {
    rows,
    sort,
    setSort,
    title,
    listKey,
    recallLoaded: () => loadedRef.current,
    rememberLoaded,
    ref,
    highlight,
    showEverything: () => {
      setView(null)
    },
    seeAll: (nextHighlight) => {
      const popular = candidates.filter((entry) => isPopularTool(entry, installCounts, orcaVersion))
      setView({
        key: viewKey,
        highlight: nextHighlight,
        popularKeys: new Set(popular.map((entry) => entry.pluginKey))
      })
      setSort('popular')
      setScrollRequest((count) => count + 1)
    },
    seeThemes: () => {
      setView(null)
      setSort('popular')
      const categories = new Set(
        [...THEME_KINDS].filter((kind) =>
          candidates.some((entry) => pluginFilterKinds(entry).has(kind))
        )
      )
      setListFilter({ ...listFilter, categories })
      setScrollRequest((count) => count + 1)
    }
  }
}
