import { useLayoutEffect, useRef } from 'react'
import { Search, X } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { uiNumberFormat } from '@/i18n/ui-intl-formatters'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Tabs, TabsList, TabsTrigger } from '../../ui/tabs'
import { scrollingAncestor } from '../catalog/use-plugin-browse-list'
import type { PluginListFilter } from './plugin-list-filter'

export type PluginCatalogFilter = 'all' | 'installed' | 'available' | 'updates'

type PluginCatalogLayoutProps = {
  filter: PluginCatalogFilter
  listFilter: PluginListFilter
  onFilterChange: (filter: PluginCatalogFilter) => void
  /** Clicking All while on All: return from a narrowed view to everything. */
  onAllReselect?: () => void
  search: string
  onSearchChange: (search: string) => void
  installedCount: number
  /** Every plugin the All tab lists; null while it's still loading. */
  totalCount: number | null
  updateCount: number
  toolbar?: React.ReactNode
  /** A row under the search, e.g. the category chips. */
  filters?: React.ReactNode
  children: React.ReactNode
}

function isPluginCatalogFilter(value: string): value is PluginCatalogFilter {
  return value === 'all' || value === 'installed' || value === 'available' || value === 'updates'
}

// The chips and search field can wrap independently as the pane narrows.
function trackToolbarHeight(toolbar: HTMLDivElement | null): (() => void) | undefined {
  const scroller = toolbar && scrollingAncestor(toolbar)
  if (!toolbar || !scroller) {
    return
  }
  const previous = scroller.style.scrollPaddingTop
  const measure = (): void => {
    scroller.style.scrollPaddingTop = `${toolbar.offsetHeight}px`
  }
  const observer = new ResizeObserver(measure)
  observer.observe(toolbar)
  measure()
  return () => {
    observer.disconnect()
    scroller.style.scrollPaddingTop = previous
  }
}

/** Install-state filter, search and tools above the one plugin list. */
export function PluginCatalogLayout({
  filter,
  listFilter,
  onFilterChange,
  onAllReselect,
  search,
  onSearchChange,
  installedCount,
  totalCount,
  updateCount,
  toolbar,
  filters,
  children
}: PluginCatalogLayoutProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const catalog = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const section = catalog.current
    const scroller = section && scrollingAncestor(section)
    if (!section || !scroller) {
      return
    }
    const offset = section.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    if (offset < 0) {
      scroller.scrollTop += offset
    }
  }, [filter, listFilter, search])
  return (
    <section
      ref={catalog}
      aria-label={t('auto.components.pluginCatalog.PluginCatalogLayout.title', 'Plugins')}
      className="@container/plugin-list -mt-3 space-y-4"
    >
      <div ref={trackToolbarHeight} className="sticky top-0 z-20 mb-1 space-y-4 bg-background py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Tabs
            className="max-w-full"
            value={filter}
            onValueChange={(value) => {
              if (isPluginCatalogFilter(value)) {
                onFilterChange(value)
              }
            }}
          >
            <TabsList
              className="max-w-full flex-wrap group-data-[orientation=horizontal]/tabs:h-auto"
              aria-label={t(
                'auto.components.pluginCatalog.PluginCatalogLayout.filter',
                'Plugin filter'
              )}
            >
              <TabsTrigger value="all" onClick={filter === 'all' ? onAllReselect : undefined}>
                {t('auto.components.pluginCatalog.PluginCatalogLayout.all', 'All')}
                {totalCount !== null ? (
                  <span className="text-xs font-normal tabular-nums text-muted-foreground @max-[300px]/plugin-list:sr-only">
                    {uiNumberFormat({}, intlLocale).format(totalCount)}
                  </span>
                ) : null}
              </TabsTrigger>
              <TabsTrigger value="installed">
                {t('auto.components.pluginCatalog.PluginCatalogLayout.installed', 'Installed')}
                <span className="text-xs font-normal tabular-nums text-muted-foreground">
                  {installedCount}
                </span>
              </TabsTrigger>
              <TabsTrigger value="available">
                {t(
                  'auto.components.pluginCatalog.PluginCatalogLayout.notInstalled',
                  'Not installed'
                )}
              </TabsTrigger>
              {updateCount > 0 ? (
                <TabsTrigger value="updates">
                  {t('auto.components.pluginCatalog.PluginCatalogLayout.updates', 'Updates')}
                  <span className="text-xs font-normal tabular-nums text-muted-foreground">
                    {updateCount}
                  </span>
                </TabsTrigger>
              ) : null}
            </TabsList>
          </Tabs>
          <div className="relative min-w-56 grow @max-xl/plugin-list:order-last @max-xl/plugin-list:basis-full">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              className="pl-9"
              aria-label={t(
                'auto.components.pluginCatalog.PluginCatalogLayout.searchLabel',
                'Search plugins'
              )}
              placeholder={t(
                'auto.components.pluginCatalog.PluginCatalogLayout.searchPlaceholder',
                'Search plugins'
              )}
              onChange={(event) => onSearchChange(event.target.value)}
            />
            {search ? (
              <Button
                variant="ghost"
                size="icon-xs"
                className="absolute top-1/2 right-1.5 -translate-y-1/2"
                aria-label={t(
                  'auto.components.pluginCatalog.PluginCatalogLayout.clearSearch',
                  'Clear search'
                )}
                onClick={() => onSearchChange('')}
              >
                <X />
              </Button>
            ) : null}
          </div>
          {toolbar ? <div className="ml-auto flex items-center gap-1">{toolbar}</div> : null}
        </div>
        {filters}
      </div>

      {children}
    </section>
  )
}
