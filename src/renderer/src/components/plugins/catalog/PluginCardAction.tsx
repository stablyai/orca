// @protected-copy scope=file
// Why: the install and review buttons on catalog cards.
import { Loader2 } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { StatusWord } from '../list/PluginStatusWord'
import { needsNewerOrca, type PluginListEntry } from '../list/plugin-list-entries'
import { installedPluginControls, type InstalledRowHandlers } from '../list/PluginManagerRows'
import type { PluginInstallPhase } from '../state/use-plugin-install-action'
import { usePluginInUse } from '../state/use-plugin-in-use'
import { PluginInUseAction } from './PluginInUseAction'

/** The Install button's words for a catalog plugin's install phase. */
export function installButtonLabel(
  phase: PluginInstallPhase | null,
  t: Translate = translate
): string {
  return phase?.kind === 'installing'
    ? t('auto.components.settings.PluginCardAction.installing', 'Installing…')
    : phase?.kind === 'error'
      ? t('auto.components.settings.PluginCardAction.retry', 'Try again')
      : t('auto.components.settings.PluginMarketplaceListingRow.install', 'Install')
}

/** One click installs only what the catalog verifies as content only; anything else is reviewed. */
function installsInOneClick(entry: PluginListEntry): boolean {
  return entry.listing?.release?.execution === 'data'
}

/** What a catalog card's single action slot offers, by state. */
export function PluginCardAction({
  entry,
  phase,
  orcaVersion,
  onInstall,
  onOpen,
  installedHandlers,
  busy = false,
  refreshing = false,
  fit = false
}: {
  entry: PluginListEntry
  refreshing?: boolean
  phase: PluginInstallPhase | null
  orcaVersion: string | null
  onInstall: () => void
  onOpen: () => void
  installedHandlers: InstalledRowHandlers
  /** A remove or switch for this plugin is in flight. */
  busy?: boolean
  /** Buttons take their label's width, for dense rows; cards share a minimum width. */
  fit?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const installed = entry.installed
  const slotWidth = fit ? 'min-w-24' : 'min-w-32'
  const inUse = usePluginInUse(installed ? entry.pluginKey : null)
  if (installed) {
    const controls = installedPluginControls(
      installed,
      entry,
      {
        busy,
        canCheckUpdate: entry.updatable,
        handlers: installedHandlers
      },
      t
    )
    const switchable =
      controls.kind !== 'review' &&
      controls.kind !== 'invalid' &&
      !entry.installed?.blockedByKillList
    const healthy = controls.kind === 'enabled' || controls.kind === 'running'
    // Why no word for on/off: the switch beside it already says it.
    const status =
      controls.action ??
      (healthy ? (
        inUse ? (
          <PluginInUseAction pluginKey={entry.pluginKey} name={entry.name} inUse={inUse} />
        ) : null
      ) : controls.kind === 'disabled' ? null : (
        controls.status
      ))
    return (
      <>
        {status}
        {switchable ? controls.toggle : null}
        {controls.more}
      </>
    )
  }
  if (entry.listing?.blockedByKillList) {
    return <StatusWord kind={entry.listing.blockedByKillList.unchecked ? 'unchecked' : 'blocked'} />
  }
  const needsOrca = needsNewerOrca(entry.minimumOrca, orcaVersion)
  if (needsOrca) {
    return (
      <span className="text-xs whitespace-nowrap text-status-warning-text">
        {t('auto.components.settings.PluginManagerRows.needsOrca', 'Needs Orca {{value0}}', {
          value0: needsOrca
        })}
      </span>
    )
  }
  if (phase?.kind === 'installing') {
    return (
      <Button variant="outline" size="xs" className={slotWidth} disabled>
        <span className="inline-grid items-center justify-items-center">
          <span className="col-start-1 row-start-1 inline-flex items-center gap-1">
            <Loader2 className="size-3 animate-spin" />
            {installButtonLabel(phase, t)}
          </span>
        </span>
      </Button>
    )
  }
  if (!installsInOneClick(entry)) {
    return (
      <Button
        variant="outline"
        size="xs"
        className={slotWidth}
        aria-label={t(
          'auto.components.settings.PluginCardAction.reviewLabel',
          'Review and install {{value0}}',
          { value0: entry.name }
        )}
        onClick={onOpen}
      >
        {t('auto.components.settings.PluginCardAction.review', 'Review & install')}
      </Button>
    )
  }
  return (
    <Button
      variant="outline"
      size="xs"
      className={slotWidth}
      disabled={refreshing}
      aria-label={t(
        'auto.components.settings.PluginManagerRows.installName',
        'Install {{value0}}',
        { value0: entry.name }
      )}
      onClick={onInstall}
    >
      <span className="inline-grid items-center justify-items-center">
        <span className="col-start-1 row-start-1">{installButtonLabel(phase, t)}</span>
        <span
          aria-hidden="true"
          className="invisible col-start-1 row-start-1 inline-flex items-center gap-1"
        >
          <Loader2 className="size-3" />
          {installButtonLabel({ kind: 'installing' }, t)}
        </span>
      </span>
    </Button>
  )
}
