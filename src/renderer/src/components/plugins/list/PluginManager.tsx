import { useCallback, useState } from 'react'
import type { PluginHostListEntry } from '#shared/plugins/plugin-list-entry'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { PluginCatalogLayout, type PluginCatalogFilter } from './PluginCatalogLayout'
import { PluginListGroup } from './PluginListGroup'
import { WebsitesPluginGroup } from './WebsitesPluginGroup'
import { isCatalogInstall, matchesPluginSearch, type PluginListEntry } from './plugin-list-entries'
import { usePluginManagerEntries } from './use-plugin-manager-entries'
import type { InstalledRowHandlers } from './PluginManagerRows'
import { PluginMarketplaceSourceDialog } from '../dialogs/PluginMarketplaceSourceDialog'
import { PluginCatalogLinkDialog } from '../dialogs/PluginCatalogLinkDialog'
import { usePluginInstallLink } from '../state/use-plugin-install-link'
import { usePluginBrowseRequest } from '../state/use-plugin-browse-request'
import { usePluginCatalog } from '../state/use-plugin-catalog'
import { usePluginHoverPrefetch } from '../state/use-plugin-hover-prefetch'
import { usePluginInstallAction } from '../state/use-plugin-install-action'
import { usePluginUpdateDialog } from '../state/use-plugin-update-dialog'
import { PluginCatalogHighlights } from '../catalog/PluginCatalogHighlights'
import {
  CatalogCard,
  CatalogNotice,
  PluginCardSkeletons,
  PluginCatalogSourceNotices,
  PluginCompactSkeletons,
  type CatalogCardHandlers
} from '../catalog/PluginCatalogGroups'
import { PluginBrowseAll } from '../catalog/PluginBrowseAll'
import { usePluginBrowseList } from '../catalog/use-plugin-browse-list'
import { PluginListToolbar } from './PluginListToolbar'
import { PluginCategoryChips } from './PluginCategoryChips'
import {
  PluginAllInstalled,
  PluginNoMatches,
  PluginNoneInstalled,
  PluginPageMissing
} from './PluginListEmptyStates'
import { PluginUpdateAllDialog } from '../dialogs/PluginUpdateAllDialog'
import {
  matchesPluginFilter,
  NO_PLUGIN_LIST_FILTER,
  pluginFilterSize,
  type PluginListFilter
} from './plugin-list-filter'
import { PluginDetailPage } from '../page/PluginDetailPage'
import { useOrcaVersion, type PluginPageNavigation } from '../state/use-plugin-page-navigation'
import type { PluginLogsState } from '../state/use-plugin-logs'

function resultCountLabel(count: number, t: Translate = translate): string {
  return count === 1
    ? t('auto.components.settings.PluginManager.resultCountOne', '1 plugin matches')
    : t('auto.components.settings.PluginManager.resultCount', '{{value0}} plugins match', {
        value0: count
      })
}

function PluginCatalogHighlightsSkeleton(): React.JSX.Element {
  return (
    <div aria-hidden="true" className="space-y-8">
      <div className="space-y-2.5">
        <div className="h-5 w-24 rounded bg-muted" />
        <PluginListGroup layout="compact" compactMobileCap={6} title="" showHeading={false}>
          <PluginCompactSkeletons />
        </PluginListGroup>
      </div>
      <div className="space-y-2.5">
        <div className="h-5 w-28 rounded bg-muted" />
        <PluginListGroup layout="grid" oneRow title="" showHeading={false}>
          <PluginCardSkeletons />
        </PluginListGroup>
      </div>
    </div>
  )
}

type PluginManagerProps = {
  plugins: readonly PluginHostListEntry[]
  pluginsLoading: boolean
  pluginsError: string | null
  busyPluginKeys: ReadonlySet<string>
  handlers: Omit<InstalledRowHandlers, 'onOpen' | 'onViewLogs' | 'onCheckUpdate'>
  onRefreshInstalled: () => Promise<void>
  /** Reloads after an install or update and opens review for any that now need it. */
  onInstalled: (pluginKeys: string | readonly string[]) => Promise<void>
  logsByPlugin: Readonly<Record<string, PluginLogsState>>
  onShowLogs: (pluginKey: string) => void
  onOpenShortcuts: () => void
  page: PluginPageNavigation
  sourcesOpen: boolean
  setSourcesOpen: (open: boolean) => void
  onConsent: (
    pluginKey: string,
    reviewedFingerprint: string,
    decision: 'approve' | 'keep-disabled'
  ) => Promise<void>
}

export function PluginManager({
  plugins,
  pluginsLoading,
  pluginsError,
  busyPluginKeys,
  handlers,
  onRefreshInstalled,
  onInstalled,
  logsByPlugin,
  onShowLogs,
  onOpenShortcuts,
  page,
  sourcesOpen,
  setSourcesOpen,
  onConsent
}: PluginManagerProps): React.JSX.Element {
  const t = useTranslate()
  const [search, setSearch] = useState('')
  const [chosenTab, setTab] = useState<PluginCatalogFilter>('all')
  const [listFilter, setListFilter] = useState<PluginListFilter>(NO_PLUGIN_LIST_FILTER)
  const { openKey, open, back } = page
  usePluginBrowseRequest({ page, setTab, setSearch, setListFilter })
  const catalog = usePluginCatalog({ onRefreshInstalled, onOpenRequested: open })
  // Why: an install counts as from a link only while the page that link opened is showing.
  const [linkedKey, setLinkedKey] = useState<string | null>(null)
  const installLink = usePluginInstallLink({
    plugins,
    sources: catalog.sources,
    listings: catalog.listings,
    loading: pluginsLoading || catalog.loading,
    loadMarketplaceData: catalog.loadMarketplaceData,
    open: (pluginKey) => {
      setLinkedKey(pluginKey)
      open(pluginKey)
    }
  })
  const openEntry = (pluginKey: string): void => {
    open(pluginKey)
    if (plugins.find((plugin) => plugin.pluginKey === pluginKey)?.hasWorker) {
      onShowLogs(pluginKey)
    }
  }
  const isFromInstallLink = useCallback(
    (pluginKey: string) => pluginKey === linkedKey && openKey === linkedKey,
    [linkedKey, openKey]
  )
  const install = usePluginInstallAction({
    fetchPreview: catalog.fetchPreview,
    onInstalled,
    isFromInstallLink
  })
  const prefetch = usePluginHoverPrefetch(catalog.fetchPreview)
  const orcaVersion = useOrcaVersion()
  const entries = usePluginManagerEntries(
    plugins,
    catalog.listings,
    catalog.sources,
    orcaVersion,
    t
  )
  const allEntries = [...entries.installed, ...entries.available]
  const query = search.trim()
  const filterSize = pluginFilterSize(listFilter)
  const narrowed = Boolean(query) || filterSize > 0
  const matches = (entry: PluginListEntry): boolean =>
    matchesPluginSearch(entry, query, t) && matchesPluginFilter(entry, listFilter)
  const installed = entries.installed.filter(matches)
  const updates = entries.installed.filter((entry) => entry.updateVersion)
  // Why: once the last update lands the Updates filter is gone, so the list falls back to Installed.
  const filter: PluginCatalogFilter =
    chosenTab === 'updates' && updates.length === 0 ? 'installed' : chosenTab
  const visibleInstalled = filter === 'updates' ? updates.filter(matches) : installed
  const listedInCatalog = (entry: PluginListEntry): boolean =>
    catalog.sources.some((source) => source.id === entry.listing?.marketplaceSourceId)
  // Why: dev folders and local installs have no catalog card to carry their switch; catalog and
  // bundled installs wait for the catalog to load, so none moves from here into a card later.
  const uncataloged = installed.filter((entry) =>
    catalog.loading ? !isCatalogInstall(entry) : !listedInCatalog(entry)
  )
  const browsing = !openKey && (filter === 'all' || filter === 'available')
  const updateDialog = usePluginUpdateDialog()
  const rowHandlers: InstalledRowHandlers = {
    ...handlers,
    onOpen: openEntry,
    onViewLogs: openEntry,
    onCheckUpdate: (entry) => updateDialog.open([entry])
  }
  const cardHandlers: CatalogCardHandlers = {
    install,
    prefetch,
    openEntry,
    orcaVersion,
    refreshing: catalog.refreshBusy,
    installedHandlers: rowHandlers,
    busyPluginKeys
  }
  const browse = usePluginBrowseList({
    // Why installed too: a plugin keeps its place in the list when it's installed, as in a store.
    candidates: browsing
      ? (filter === 'all' ? allEntries : entries.available).filter(
          (entry) => listedInCatalog(entry) && matches(entry)
        )
      : [],
    listings: browsing ? catalog.listings : [],
    query,
    listFilter,
    setListFilter,
    filter,
    t
  })
  const resultCount =
    filter === 'installed' || filter === 'updates'
      ? visibleInstalled.length
      : browse.rows.length + (filter === 'all' ? uncataloged.length : 0)
  const installedReady = !pluginsLoading && !pluginsError
  const catalogReady = !catalog.loading && (!catalog.error || catalog.sources.length > 0)
  const resultsReady = installedReady && (!browsing || catalogReady)
  const nothingMatches = narrowed && resultsReady && resultCount === 0
  const everythingInstalled =
    filter === 'available' &&
    !narrowed &&
    !browse.highlight &&
    resultsReady &&
    !catalog.error &&
    catalog.sources.length > 0 &&
    catalog.sources.every((source) => !source.error) &&
    browse.rows.length === 0

  const installedTitle = t('auto.components.settings.PluginManager.installed', 'Installed')
  const installedGroup = pluginsLoading ? (
    <PluginListGroup layout="grid" title={installedTitle} showHeading={false}>
      <PluginCardSkeletons />
    </PluginListGroup>
  ) : pluginsError ? (
    <PluginListGroup
      title={installedTitle}
      showHeading={false}
      notice={
        <CatalogNotice
          tone="error"
          title={t(
            'auto.components.settings.PluginManager.installedFailedTitle',
            'Couldn’t read your installed plugins.'
          )}
          body={pluginsError}
          actions={
            <Button variant="ghost" size="xs" onClick={() => void onRefreshInstalled()}>
              {t('auto.components.settings.PluginManager.retry', 'Retry')}
            </Button>
          }
        />
      }
    />
  ) : filter === 'all' ? (
    uncataloged.length > 0 ? (
      <PluginListGroup
        layout="grid"
        title={installedTitle}
        detail={
          // Why: with no catalog loaded every installed plugin lands here, listed or not.
          catalog.sources.length > 0
            ? t('auto.components.settings.PluginManager.notFromCatalog', 'not from a catalog')
            : undefined
        }
      >
        {uncataloged.map((entry) => (
          <CatalogCard key={entry.pluginKey} entry={entry} handlers={cardHandlers} />
        ))}
      </PluginListGroup>
    ) : null
  ) : (
    <PluginListGroup
      layout="grid"
      title={
        filter === 'updates'
          ? t('auto.components.settings.PluginManager.updatesTitle', 'Updates')
          : installedTitle
      }
      showHeading={false}
    >
      {visibleInstalled.map((entry) => (
        <CatalogCard key={entry.pluginKey} entry={entry} handlers={cardHandlers} />
      ))}
    </PluginListGroup>
  )

  const openedEntry = openKey
    ? [...entries.installed, ...entries.available].find((entry) => entry.pluginKey === openKey)
    : null
  const dialogs = (
    <>
      <PluginUpdateAllDialog
        key={updateDialog.opens}
        open={updateDialog.entries !== null}
        entries={updateDialog.entries ?? []}
        orcaVersion={orcaVersion}
        onClose={updateDialog.close}
        onUpdated={onInstalled}
      />
      <PluginMarketplaceSourceDialog
        open={sourcesOpen}
        sources={catalog.sources}
        loading={catalog.loading || catalog.refreshBusy}
        loadError={catalog.error}
        onOpenChange={setSourcesOpen}
        onChanged={catalog.loadMarketplaceData}
      />
      <PluginCatalogLinkDialog
        catalog={installLink.catalogToAdd}
        onCancel={installLink.cancelCatalog}
        onConfirm={installLink.confirmCatalog}
      />
    </>
  )
  if (openKey && !openedEntry) {
    return (
      <>
        <PluginPageMissing
          loading={pluginsLoading || catalog.loading || installLink.refreshingKey === openKey}
          onBack={back}
        />
        {dialogs}
      </>
    )
  }
  if (openedEntry) {
    return (
      <>
        <PluginDetailPage
          key={openedEntry.pluginKey}
          entry={openedEntry}
          busy={busyPluginKeys.has(openedEntry.pluginKey)}
          orcaVersion={orcaVersion}
          logsState={logsByPlugin[openedEntry.pluginKey]}
          handlers={rowHandlers}
          fetchPreview={catalog.fetchPreview}
          install={install}
          refreshing={catalog.refreshBusy}
          reloadCatalog={catalog.rereadCachedCatalog}
          onConsent={onConsent}
          onBack={back}
          hasPreviousPage={page.previousKey !== null}
          onOpenShortcuts={onOpenShortcuts}
          entries={entries}
          onOpenPlugin={openEntry}
        />
        {dialogs}
      </>
    )
  }

  return (
    <>
      <PluginCatalogLayout
        filter={filter}
        listFilter={listFilter}
        onFilterChange={setTab}
        onAllReselect={browse.showEverything}
        search={search}
        onSearchChange={setSearch}
        installedCount={plugins.length}
        totalCount={
          catalog.loading || pluginsLoading
            ? null
            : entries.installed.length + entries.available.filter(listedInCatalog).length
        }
        updateCount={updates.length}
        filters={
          <PluginCategoryChips entries={allEntries} filter={listFilter} onChange={setListFilter} />
        }
        toolbar={
          <PluginListToolbar
            updateCount={filter === 'updates' ? updates.length : 0}
            onUpdateAll={() => updateDialog.open(updates)}
            filter={listFilter}
            sources={catalog.sources}
            onFilterChange={setListFilter}
            refreshBusy={catalog.refreshBusy}
            onRefresh={() => void catalog.refresh()}
          />
        }
      >
        {!narrowed && (filter === 'all' || filter === 'installed') ? <WebsitesPluginGroup /> : null}
        {catalog.error && catalog.sources.length > 0 ? (
          <CatalogNotice
            tone="error"
            title={catalog.error}
            body=""
            actions={
              <Button variant="ghost" size="xs" onClick={() => void catalog.refresh()}>
                {t('auto.components.settings.PluginManager.retry', 'Retry')}
              </Button>
            }
          />
        ) : null}
        {nothingMatches && browsing ? (
          <PluginCatalogSourceNotices catalog={catalog} openSources={() => setSourcesOpen(true)} />
        ) : null}
        {nothingMatches ? (
          <PluginNoMatches
            query={query}
            filtered={filterSize > 0}
            onClear={() => {
              setSearch('')
              setListFilter(NO_PLUGIN_LIST_FILTER)
            }}
          />
        ) : !browsing && installedReady && visibleInstalled.length === 0 ? (
          <PluginNoneInstalled onBrowse={() => setTab('all')} />
        ) : everythingInstalled ? (
          <PluginAllInstalled onShowInstalled={() => setTab('installed')} />
        ) : browsing ? (
          <div className="@container/plugin-catalog space-y-8">
            {!narrowed && !browse.highlight ? (
              catalog.loading ? (
                <PluginCatalogHighlightsSkeleton />
              ) : installedReady ? (
                <PluginCatalogHighlights
                  entries={allEntries}
                  orcaVersion={orcaVersion}
                  cardHandlers={cardHandlers}
                  onSeeAll={browse.seeAll}
                  onSeeThemes={browse.seeThemes}
                />
              ) : null
            ) : null}
            {/* Why the error and loading too: until installed plugins are read, Not installed can't tell what you have. */}
            {(filter === 'all' && !browse.highlight) || !installedReady ? installedGroup : null}
            {filter === 'available' && !installedReady ? null : (
              <PluginBrowseAll
                browse={browse}
                catalog={catalog}
                cardHandlers={cardHandlers}
                openSources={() => setSourcesOpen(true)}
              />
            )}
          </div>
        ) : (
          <div className="@container/plugin-catalog">{installedGroup}</div>
        )}
        <p className="sr-only" aria-live="polite">
          {narrowed && resultsReady ? resultCountLabel(resultCount, t) : ''}
        </p>
      </PluginCatalogLayout>
      {dialogs}
    </>
  )
}
