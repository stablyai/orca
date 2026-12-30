import { pluginCatalogGitCopy } from '../presentation/plugin-catalog-git-copy'
import { memo } from 'react'
import { pluginBlockCopy } from '../presentation/plugin-block-copy'
import { AlertTriangle, CircleAlert } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { Button } from '../../ui/button'
import type { PluginListEntry } from '../list/plugin-list-entries'
import { PluginCard } from '../list/PluginCard'
import { PluginCompactCard } from '../list/PluginCompactCard'
import { PluginChips } from '../list/PluginChips'
import { PluginCardAction } from './PluginCardAction'
import { Badge } from '../../ui/badge'
import { PluginCategoryBadge } from '../list/PluginCategoryBadge'
import { usePluginArtPalettes } from '../state/use-plugin-art-palettes'
import { installedPluginControls, type InstalledRowHandlers } from '../list/PluginManagerRows'
import type { usePluginCatalog } from '../state/use-plugin-catalog'
import type { usePluginHoverPrefetch } from '../state/use-plugin-hover-prefetch'
import type { usePluginInstallAction } from '../state/use-plugin-install-action'

export function CatalogNotice({
  tone,
  title,
  body,
  actions
}: {
  tone: 'warning' | 'error'
  title: string
  body: string
  actions: React.ReactNode
}): React.JSX.Element {
  const Icon = tone === 'warning' ? AlertTriangle : CircleAlert
  return (
    <div
      role="status"
      data-tone={tone}
      className="flex items-start gap-2.5 rounded-xl border border-border/50 bg-card/50 px-4 py-2.5 text-xs data-[tone=warning]:bg-status-warning/7"
    >
      <Icon
        data-tone={tone}
        className="mt-0.5 size-3.5 shrink-0 text-muted-foreground data-[tone=warning]:text-status-warning"
        aria-hidden="true"
      />
      <p className="min-w-0 flex-1 leading-5">
        <span className="font-medium text-foreground">{title}</span>{' '}
        <span className="text-muted-foreground">{body}</span>
      </p>
      <div className="-my-0.5 flex shrink-0 gap-1">{actions}</div>
    </div>
  )
}

export type CatalogCardHandlers = {
  install: ReturnType<typeof usePluginInstallAction>
  prefetch: ReturnType<typeof usePluginHoverPrefetch>
  openEntry: (pluginKey: string) => void
  installedHandlers: InstalledRowHandlers
  busyPluginKeys: ReadonlySet<string>
  orcaVersion: string | null
  /** A catalog refresh is in flight; installs wait for it. */
  refreshing: boolean
}

export const CatalogCard = memo(function CatalogCard({
  entry,
  handlers,
  metaDetail,
  variant = 'cover',
  rank
}: {
  entry: PluginListEntry
  handlers: CatalogCardHandlers
  metaDetail?: string
  /** `compact` is the dense row card long lists and charts use. */
  variant?: 'cover' | 'compact'
  rank?: number
}): React.JSX.Element {
  const t = useTranslate()
  const palettes = usePluginArtPalettes(entry.pluginKey, entry.listing?.release?.themePreview)
  const phase = handlers.install.phaseOf(entry.pluginKey)
  const listing = entry.listing
  const installed = entry.installed
  const release = listing?.release
  // Why only full access: it is the one trust level worth a chip; the page's access section says the rest.
  const fullAccess =
    (installed?.execution ?? release?.execution) === 'trusted-worker' || installed?.hasWorker
  const controls = installed
    ? installedPluginControls(
        installed,
        entry,
        {
          busy: handlers.busyPluginKeys.has(entry.pluginKey),
          canCheckUpdate: entry.updatable,
          handlers: handlers.installedHandlers
        },
        t
      )
    : null
  const installError =
    controls?.tone === 'destructive' && typeof controls.description === 'string'
      ? controls.description
      : null
  const notice: { text: string; tone: 'destructive' } | undefined =
    phase?.kind === 'error'
      ? { text: phase.message, tone: 'destructive' }
      : listing?.blockedByKillList && !listing.blockedByKillList.unchecked && !entry.installed
        ? { text: pluginBlockCopy(listing.blockedByKillList, t), tone: 'destructive' }
        : installError
          ? { text: installError, tone: 'destructive' }
          : undefined
  const fullAccessBadge = fullAccess ? (
    <Badge variant="hostContext">
      {t('auto.components.settings.pluginConsentCopy.fullAccess', 'Full access')}
    </Badge>
  ) : null
  const onOpen = (): void => handlers.openEntry(entry.pluginKey)
  const onIntent = listing && !entry.installed ? () => handlers.prefetch.intend(listing) : undefined
  const action = (
    <PluginCardAction
      entry={entry}
      phase={phase}
      orcaVersion={handlers.orcaVersion}
      refreshing={handlers.refreshing}
      fit={variant === 'compact'}
      onInstall={() => {
        if (listing) {
          void handlers.install.install(listing)
        }
      }}
      onOpen={onOpen}
      busy={handlers.busyPluginKeys.has(entry.pluginKey)}
      installedHandlers={handlers.installedHandlers}
    />
  )
  if (variant === 'compact') {
    return (
      <PluginCompactCard
        entry={entry}
        palettes={palettes}
        rank={rank}
        statusText={controls?.statusText}
        metaDetail={metaDetail}
        notice={notice}
        chips={
          <>
            {fullAccessBadge}
            {/* Why public catalogs go unlabelled: they are the default; any other source is named. */}
            <PluginChips entry={entry} hideSource={entry.installCountEligible === true} />
          </>
        }
        onOpen={onOpen}
        onIntent={onIntent}
        onIntentEnd={handlers.prefetch.cancel}
        action={action}
      />
    )
  }
  return (
    <PluginCard
      entry={entry}
      statusText={controls?.statusText}
      palettes={palettes}
      metaDetail={metaDetail}
      notice={notice}
      chips={
        <>
          <PluginCategoryBadge entry={entry} />
          {fullAccessBadge}
          <PluginChips entry={entry} />
        </>
      }
      onOpen={onOpen}
      onIntent={onIntent}
      onIntentEnd={handlers.prefetch.cancel}
      action={action}
    />
  )
})

/** Card placeholders with the real card geometry, so the grid doesn't jump when data lands. */
export function PluginCardSkeletons(): React.JSX.Element {
  return (
    <>
      {[0, 1, 2, 3].map((index) => (
        <li
          key={index}
          aria-hidden="true"
          className="overflow-hidden rounded-xl border border-border/70 bg-card"
        >
          <div className="aspect-[16/10] border-b border-border/70 bg-muted/60" />
          <div className="space-y-2 px-3.5 py-3">
            <div className="h-3.5 w-1/2 rounded bg-muted" />
            <div className="h-3 w-1/3 rounded bg-muted" />
            <div className="h-9 rounded bg-muted/60" />
          </div>
        </li>
      ))}
    </>
  )
}

/** Compact row placeholders while the catalog loads. */
export function PluginCompactSkeletons(): React.JSX.Element {
  return (
    <>
      {[0, 1, 2, 3, 4, 5].map((index) => (
        <li
          key={index}
          aria-hidden="true"
          className="flex items-center gap-3 rounded-lg border border-border/60 bg-card px-3 py-2.5"
        >
          <div className="aspect-[16/10] w-16 shrink-0 rounded-md bg-muted" />
          <div className="flex-1 space-y-1.5">
            <div className="h-3.5 w-1/2 rounded bg-muted" />
            <div className="h-3 w-3/4 rounded bg-muted/60" />
            <div className="h-2.5 w-1/3 rounded bg-muted/60" />
          </div>
        </li>
      ))}
    </>
  )
}

/** Per-catalog load failures and stale copies, above the one merged list. */
export function PluginCatalogSourceNotices({
  catalog,
  openSources
}: {
  catalog: ReturnType<typeof usePluginCatalog>
  openSources: () => void
}): React.JSX.Element | null {
  const intlLocale = useIntlLocale()
  const t = useTranslate()
  const listedSources = new Set(catalog.listings.map((listing) => listing.marketplaceSourceId))
  const notices = catalog.sources.flatMap((source) => {
    const gitHelp = pluginCatalogGitCopy(source.error, t)
    const name = source.marketplace?.name ?? source.source.url
    if (source.error && !listedSources.has(source.id)) {
      return [
        <CatalogNotice
          key={source.id}
          tone="error"
          title={t(
            'auto.components.settings.PluginManager.namedSourceFailedTitle',
            'Couldn’t load {{value0}}.',
            { value0: name }
          )}
          body={
            gitHelp ??
            t(
              'auto.components.settings.PluginManager.sourceFailedBody',
              'Your installed plugins keep working.'
            )
          }
          actions={
            <>
              <Button variant="ghost" size="xs" onClick={() => void catalog.refresh()}>
                {t('auto.components.settings.PluginManager.retry', 'Retry')}
              </Button>
              <Button variant="ghost" size="xs" onClick={() => openSources()}>
                {t('auto.components.settings.PluginManager.sources', 'Sources…')}
              </Button>
            </>
          }
        />
      ]
    }
    if (source.error || source.stale) {
      return [
        <CatalogNotice
          key={source.id}
          tone="warning"
          title={t(
            'auto.components.settings.PluginManager.namedSourceStaleTitle',
            'Couldn’t refresh {{value0}}.',
            { value0: name }
          )}
          body={
            gitHelp ??
            (source.marketplace
              ? t(
                  'auto.components.settings.PluginManager.sourceStaleBody',
                  'Showing the copy from {{value0}}.',
                  { value0: formatUiShortTimeAgo(source.marketplace.fetchedAt, intlLocale) }
                )
              : '')
          }
          actions={
            <Button variant="ghost" size="xs" onClick={() => void catalog.refresh()}>
              {t('auto.components.settings.PluginManager.retry', 'Retry')}
            </Button>
          }
        />
      ]
    }
    return []
  })
  return notices.length > 0 ? <div className="space-y-2">{notices}</div> : null
}
