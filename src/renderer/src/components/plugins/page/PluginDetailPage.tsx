import { SettingsBackButton } from '@/components/settings/navigation/SettingsBackButton'
import { pluginBlockCopy } from '../presentation/plugin-block-copy'
import { pluginDisplayText } from '../../../../../shared/plugins/plugin-display-text'
import { Fragment, useEffect, useMemo, useRef } from 'react'
import { BadgeCheck } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { pluginOfficialLabel } from '../presentation/plugin-official-label'
import { Button } from '../../ui/button'
import {
  needsNewerOrca,
  pluginEntryManagingTeams,
  type PluginListEntry
} from '../list/plugin-list-entries'
import { PluginDetailAlert as Alert } from './PluginDetailAlert'
import { usePluginPageAction } from './PluginPageAction'
import { PluginPageHero, PluginScreenshots } from './PluginPageHero'
import { usePluginArtPalettes } from '../state/use-plugin-art-palettes'
import { usePluginPageModel } from '../state/use-plugin-page-model'
import type { usePluginInstallAction } from '../state/use-plugin-install-action'
import { PluginDetailInfo, PluginReleaseNotes } from './PluginDetailInfo'
import { PluginAddsSection } from './PluginAddsSection'
import { PluginAccessSection, PluginLogsSection } from './PluginDetailSections'
import { PluginSettingsSection } from './PluginSettingsSection'
import { installedPluginControls, type InstalledRowHandlers } from '../list/PluginManagerRows'
import { PluginChips } from '../list/PluginChips'
import type { PluginPagePreview } from '../state/use-plugin-catalog'
import type { PluginLogsState } from '../state/use-plugin-logs'
import { pluginPublisherNotice } from '../presentation/plugin-publisher-trust'
import { PluginNotOfficialWarning } from '../review/PluginNotOfficialWarning'
import {
  pluginAuthor,
  pluginAuthorCatalogId,
  pluginsBySamePublisher
} from '../presentation/plugin-author'
import {
  pluginInstallCountLabel,
  usePluginInstallCount
} from '../presentation/plugin-install-count'
import { PluginAuthorByline, PluginMoreFromAuthor } from './PluginAuthor'
import { PluginPageIcon } from './PluginPageIcon'
import { PluginAccessBadge } from './PluginAccessBadge'

type PluginDetailPageProps = {
  entry: PluginListEntry
  busy: boolean
  orcaVersion: string | null
  logsState: PluginLogsState | undefined
  handlers: InstalledRowHandlers
  fetchPreview: (listing: NonNullable<PluginListEntry['listing']>) => Promise<PluginPagePreview>
  install: ReturnType<typeof usePluginInstallAction>
  /** A catalog refresh is in flight. */
  refreshing: boolean
  /** Rereads the host's catalog; Show newer uses it when only the preview saw the newer release. */
  reloadCatalog: () => Promise<readonly NonNullable<PluginListEntry['listing']>[] | null>
  onConsent: (
    pluginKey: string,
    reviewedFingerprint: string,
    decision: 'approve' | 'keep-disabled'
  ) => Promise<void>
  onBack: () => void
  hasPreviousPage?: boolean
  onOpenShortcuts: () => void
  /** Every displayed plugin, to find matching publisher declarations. */
  entries: Parameters<typeof pluginsBySamePublisher>[1]
  onOpenPlugin: (pluginKey: string) => void
}

function sourceLabel(entry: PluginListEntry, t: Translate = translate): string | null {
  const source = entry.installed?.source
  if (entry.installed?.bundled || source?.kind === 'bundled') {
    return t('auto.components.settings.PluginDetailPage.bundled', 'Bundled with Quibo')
  }
  if (source?.kind === 'local-path') {
    return t('auto.components.settings.PluginDetailPage.localFolder', 'Local folder')
  }
  if (source?.kind === 'git') {
    return t('auto.components.settings.PluginDetailPage.gitUrl', 'Git URL')
  }
  // Why: the verified-source chip already names a community catalog.
  return entry.verifiedSource.kind === 'catalog' ? null : (entry.listing?.marketplaceName ?? null)
}

/** One plugin's page: what it adds, what it can reach, where it came from, and its logs. */
export function PluginDetailPage({
  entry: currentEntry,
  busy,
  orcaVersion,
  logsState,
  handlers,
  fetchPreview,
  install,
  refreshing,
  reloadCatalog,
  onConsent,
  onBack,
  hasPreviousPage = false,
  onOpenShortcuts,
  entries,
  onOpenPlugin
}: PluginDetailPageProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const model = usePluginPageModel({
    entry: currentEntry,
    fetchPreview,
    refreshing,
    reloadCatalog
  })
  const { entry, plugin, listing, preview, stale } = model
  const palettes = usePluginArtPalettes(entry.pluginKey, listing?.release?.themePreview)
  const tooNew = needsNewerOrca(entry.minimumOrca, orcaVersion) !== null
  // Why: a fetched manifest names the plugin exactly; older catalogs only give its key.
  const name = entry.nameShowsPublisher
    ? entry.name
    : pluginDisplayText(plugin?.name ?? preview?.manifest.name ?? entry.name, entry.official, t)
  const publisherNotice = pluginPublisherNotice({
    official: entry.official,
    managedByTeams: pluginEntryManagingTeams(entry),
    execution: model.execution,
    manifest: model.manifest,
    // Why null without a release or host types: an empty list would read as "no translations".
    types: plugin ? (plugin.types ?? null) : listing?.release ? entry.types : null
  })
  const action = usePluginPageAction({
    entry,
    name,
    model,
    unavailable: Boolean(listing?.blockedByKillList) || tooNew,
    busy,
    install,
    onConsent
  })
  const headingRef = useRef<HTMLHeadingElement>(null)
  const author = pluginAuthor(entry, t)
  const authorPlugins = useMemo(() => pluginsBySamePublisher(entry, entries), [entry, entries])
  const installCount = usePluginInstallCount(entry)

  useEffect(() => {
    headingRef.current?.focus()
  }, [entry.pluginKey])

  const controls = plugin
    ? installedPluginControls(
        plugin,
        entry,
        {
          busy,
          canCheckUpdate: entry.updatable,
          handlers,
          inPage: true
        },
        t
      )
    : null
  const version = plugin?.version ?? preview?.manifest.version ?? entry.version
  const description = pluginDisplayText(
    plugin?.description ?? preview?.manifest.description ?? entry.description ?? '',
    entry.official,
    t
  )

  let alert: React.ReactNode = null
  if (plugin?.blockedByKillList) {
    alert = (
      <Alert
        tone="destructive"
        title={t('auto.components.settings.PluginStatus.blocked', 'Blocked')}
        body={pluginBlockCopy(plugin.blockedByKillList, t, true)}
      />
    )
  } else if (controls?.kind === 'error') {
    alert = (
      <Alert
        tone="destructive"
        title={t(
          'auto.components.settings.PluginDetailPage.stoppedTitle',
          'Stopped after an error'
        )}
        body={
          // Why: a content-only plugin has no code to crash; its files failed to load.
          plugin?.execution === 'data'
            ? t(
                'auto.components.settings.PluginDetailPage.stoppedDataBody',
                'Couldn’t load its files. Restart to try again.'
              )
            : t(
                'auto.components.settings.PluginDetailPage.stoppedBody',
                'It kept crashing. Restart to try again.'
              )
        }
      />
    )
  } else if (controls?.kind === 'invalid') {
    alert = (
      <Alert
        tone="destructive"
        title={t(
          'auto.components.settings.PluginDetailPage.invalidTitle',
          'Quibo can’t load this plugin'
        )}
        body={typeof controls.description === 'string' ? controls.description : ''}
      />
    )
  } else if (!plugin && listing?.blockedByKillList) {
    alert = (
      <Alert
        tone="destructive"
        title={t('auto.components.settings.PluginStatus.blocked', 'Blocked')}
        body={pluginBlockCopy(listing.blockedByKillList, t)}
      />
    )
  } else if (stale) {
    alert = (
      <Alert
        tone="info"
        title={t('auto.components.settings.PluginDetailPage.newerTitle', 'Newer version available')}
        body={
          model.rereadFailed
            ? t(
                'auto.components.settings.PluginMarketplaceBrowser.refreshFailed',
                "Couldn't refresh catalogs. Try again."
              )
            : t(
                'auto.components.settings.PluginDetailPage.newerBody',
                'The catalog changed while you were here.'
              )
        }
        action={
          <Button variant="outline" size="xs" disabled={model.rereading} onClick={model.showNewer}>
            {t('auto.components.settings.PluginDetailPage.showNewer', 'Show newer')}
          </Button>
        }
      />
    )
  } else if (!plugin && tooNew) {
    alert = (
      <Alert
        tone="warning"
        title={t(
          'auto.components.settings.PluginDetailPage.needsOrcaTitle',
          'Needs Quibo {{value0}} or later',
          {
            value0: entry.minimumOrca ?? ''
          }
        )}
        body={t(
          'auto.components.settings.PluginDetailPage.needsOrcaBody',
          'You have Quibo {{value0}}.',
          {
            value0: orcaVersion ?? ''
          }
        )}
      />
    )
  }

  // Why a max width: the 16:10 hero scales with the column, so on wide windows it filled the screen.
  return (
    <article
      aria-labelledby="plugin-detail-heading"
      className="@container/plugin-detail mx-auto w-full max-w-5xl"
    >
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <SettingsBackButton
          onBack={onBack}
          label={
            hasPreviousPage
              ? t('auto.components.settings.PluginDetailPage.backToPlugin', 'Back')
              : t('settings.breadcrumb.back', 'Back to {{label}}', {
                  label: t('auto.components.settings.PluginDetailPage.back', 'Plugins')
                })
          }
        />
        <PluginPageIcon entry={entry} icon={model.images?.icon} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3
              id="plugin-detail-heading"
              ref={headingRef}
              tabIndex={-1}
              className="min-w-0 truncate text-2xl font-semibold tracking-tight outline-none"
            >
              {name}
            </h3>
            {entry.official ? (
              <BadgeCheck
                className="plugin-security-chrome size-5 shrink-0 text-muted-foreground"
                role="img"
                aria-label={pluginOfficialLabel(t)}
              />
            ) : null}
          </div>
          <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
            {author ? <PluginAuthorByline author={author} /> : null}
            {[
              version ? `v${version}` : null,
              installCount !== null ? pluginInstallCountLabel(installCount, t, intlLocale) : null,
              sourceLabel(entry, t)
            ]
              .filter(Boolean)
              .map((fact, index) => (
                <Fragment key={fact}>
                  {author || index > 0 ? <span aria-hidden="true">·</span> : null}
                  <span>{fact}</span>
                </Fragment>
              ))}
          </div>
          {/* Why always there: installing fills this line instead of pushing the page down. */}
          <div className="mt-2 flex min-h-5 flex-wrap items-center gap-x-3 gap-y-1.5">
            {action.consentTrust ? <PluginAccessBadge trust={action.consentTrust} /> : null}
            <PluginChips entry={entry} />
            {controls && controls.kind !== 'review' ? controls.status : null}
            {action.status}
          </div>
          {description ? (
            <p className="mt-3 max-w-prose text-sm leading-6 text-foreground/85">{description}</p>
          ) : null}
          {entry.alsoListedBy.length > 0 ? (
            <p data-plugin-also-listed="" className="mt-1 text-xs text-muted-foreground">
              {t(
                'auto.components.settings.PluginDetailPage.alsoListedBy',
                'Also listed by {{value0}}. Updates come only from the catalog it was installed from; to switch, remove it and install it again.',
                { value0: entry.alsoListedBy.join(', ') }
              )}
            </p>
          ) : null}
        </div>
        {/* Why one slot: Install, Install & enable, Enable and the installed switch all sit here,
            so a state change never moves the page. */}
        <div className="flex min-h-9 items-center gap-2">
          {action.header}
          {controls && controls.kind !== 'review' ? (
            <>
              {controls.action}
              {controls.toggle}
            </>
          ) : null}
          {controls ? controls.more : null}
        </div>
      </div>
      {publisherNotice !== 'none' && !(action.consent && publisherNotice === 'code') ? (
        // Why above the consent: it is part of the install decision, read before the access list.
        <div className="mt-4">
          <PluginNotOfficialWarning
            notice={publisherNotice}
            publisher={entry.publisher}
            moment={plugin ? 'installed' : 'install'}
          />
        </div>
      ) : null}
      {action.body}
      {alert}
      <div className="mt-6 grid grid-cols-[minmax(0,1fr)_14.5rem] gap-7 @max-2xl/plugin-detail:grid-cols-1 @max-2xl/plugin-detail:gap-0">
        <div className="min-w-0">
          {/* Why after the decision: the picture must never push Install or Enable below the fold. */}
          <PluginPageHero entry={entry} images={model.images} palettes={palettes} />
          <PluginScreenshots images={model.images} />
          <PluginAddsSection
            plugin={plugin}
            preview={preview}
            summary={listing?.release?.contributes}
            themePreview={listing?.release?.themePreview}
            types={entry.types}
            onOpenShortcuts={onOpenShortcuts}
          />
          {action.consent}
          {/* Why installed only: before install, and while it waits for review, the consent above says this. */}
          {plugin && controls?.kind !== 'review' ? (
            <PluginAccessSection capabilities={plugin.capabilities} trust={model.trust} />
          ) : null}
          {plugin ? (
            <PluginSettingsSection
              pluginKey={plugin.pluginKey}
              revision={`${plugin.version}:${plugin.consentFingerprint ?? ''}`}
            />
          ) : null}
          <PluginReleaseNotes entry={entry} />
          {plugin?.hasWorker ? <PluginLogsSection state={logsState} /> : null}
          {author ? (
            <PluginMoreFromAuthor
              author={author}
              plugins={authorPlugins}
              onOpenPlugin={onOpenPlugin}
            />
          ) : null}
        </div>
        <PluginDetailInfo
          entry={entry}
          version={version}
          author={author}
          authorPluginCount={
            author && pluginAuthorCatalogId(entry) ? authorPlugins.length + 1 : null
          }
        />
      </div>
    </article>
  )
}
