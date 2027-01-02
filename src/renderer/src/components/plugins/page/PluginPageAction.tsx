// @protected-copy scope=file
// Why: the install and enable buttons and their failure copy.
import { useState } from 'react'
import { AlertTriangle, Loader2, ShieldCheck } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import type { PluginListEntry } from '../list/plugin-list-entries'
import { installedPluginTrust } from '@/store/plugins/installation/plugin-access-profile'
import { pluginConsentErrorMessage } from '../presentation/plugin-error-presentation'
import { pluginNeedsReview } from '../presentation/plugin-status-presentation'
import { PluginDetailAlert } from './PluginDetailAlert'
import { PluginInstallConsent } from '../review/PluginInstallConsent'
import type { PluginTrust } from '@/store/plugins/installation/plugin-access-profile'
import { PluginThemeUseNow } from './PluginThemeUseNow'
import type { usePluginInstallAction } from '../state/use-plugin-install-action'
import { usePluginInUse } from '../state/use-plugin-in-use'
import { PluginInUseAction } from '../catalog/PluginInUseAction'
import { installButtonLabel } from '../catalog/PluginCardAction'
import type { usePluginPageModel } from '../state/use-plugin-page-model'

type PluginPageActionProps = {
  entry: PluginListEntry
  /** The name the page shows: the manifest's once read, else the catalog's. */
  name: string
  model: ReturnType<typeof usePluginPageModel>
  unavailable: boolean
  busy: boolean
  install: ReturnType<typeof usePluginInstallAction>
  onConsent: (
    pluginKey: string,
    reviewedFingerprint: string,
    decision: 'approve' | 'keep-disabled'
  ) => Promise<void>
}

/** Where the page's decision renders: top-right beside the name, the status line under the
 *  publisher, notices under the header, and the consent in the page's main column. */
type PluginPageActionParts = {
  /** Top-right, beside the title; null leaves the slot to the installed controls. */
  header: React.ReactNode
  /** The line under the publisher, reserved on every page. */
  status: React.ReactNode
  body: React.ReactNode
  /** What it can access, read before deciding; the header's access badge jumps to it. */
  consent: React.ReactNode
  /** Known once its files are read; null hides the header's access badge. */
  consentTrust: PluginTrust | null
}

function ContentOnlyNote(): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className="plugin-security-chrome inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <ShieldCheck className="size-3.5" aria-hidden="true" />
      {t('auto.components.settings.PluginPageAction.contentOnly', 'Content only')}
    </span>
  )
}

/** Why Install is still off, beside it; the consent below says the same at length. */
function ConsentReadingStatus({
  reading,
  failed,
  onRetry
}: {
  reading: boolean
  failed: boolean
  onRetry: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (failed) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-status-warning-text">
        <AlertTriangle className="size-3.5" aria-hidden="true" />
        {t(
          'auto.components.settings.PluginDetailSections.accessFailed',
          'Couldn’t read its access'
        )}
        <Button variant="link" size="xs" onClick={onRetry}>
          {t('auto.components.settings.PluginDetailSections.retry', 'Retry')}
        </Button>
      </span>
    )
  }
  if (!reading) {
    return null
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
      {t('auto.components.settings.PluginDetailSections.accessLoading', 'Reading the plugin…')}
    </span>
  )
}

/** One-click "Use now" for an installed plugin's themes; empty (and hidden) for anything else. */
function UseNowLine({ pluginKey }: { pluginKey: string }): React.JSX.Element {
  return (
    <div data-use-now-line="" className="mt-3 flex items-center empty:hidden">
      <PluginThemeUseNow pluginKey={pluginKey} />
    </div>
  )
}

/**
 * The page's one decision: Install for content only, Install & enable with its consent for
 * anything else, or Enable for an installed plugin waiting for review. Nothing opens a dialog.
 */
export function usePluginPageAction({
  entry,
  name,
  model,
  unavailable,
  busy,
  install,
  onConsent
}: PluginPageActionProps): PluginPageActionParts {
  const t = useTranslate()
  const [consentError, setConsentError] = useState<string | null>(null)
  const { plugin, listing, execution, preview, trust } = model
  const inUse = usePluginInUse(plugin?.pluginKey ?? null)
  const phase = install.phaseOf(entry.pluginKey)
  const none: PluginPageActionParts = {
    header: null,
    status: null,
    body: null,
    consent: null,
    consentTrust: null
  }

  if (plugin && pluginNeedsReview(plugin) && plugin.consentFingerprint) {
    const fingerprint = plugin.consentFingerprint
    const decide = (decision: 'approve' | 'keep-disabled'): void => {
      setConsentError(null)
      void onConsent(plugin.pluginKey, fingerprint, decision).catch((cause: unknown) => {
        console.warn('[plugins] consent update failed:', cause)
        setConsentError(pluginConsentErrorMessage(cause))
      })
    }
    const enableLabel = t('auto.components.settings.PluginConsentDialog.enable', 'Enable plugin')
    return {
      ...none,
      header: (
        <>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => decide('keep-disabled')}>
            {t('auto.components.settings.PluginInstallConsent.keepOff', 'Keep off')}
          </Button>
          <Button
            size="sm"
            className="min-w-36"
            disabled={busy}
            aria-label={`${enableLabel}: ${name}`}
            onClick={() => decide('approve')}
          >
            {busy ? <Loader2 className="animate-spin" /> : null}
            {enableLabel}
          </Button>
        </>
      ),
      // Why here: Enable sits beside the name, so its failure shows under the header.
      body: consentError ? (
        <PluginDetailAlert
          tone="destructive"
          title={t(
            'auto.components.settings.PluginPageAction.enableFailedTitle',
            'Couldn’t enable it'
          )}
          body={consentError}
        />
      ) : null,
      consentTrust: trust ?? installedPluginTrust(plugin, null),
      consent: (
        <PluginInstallConsent
          trust={trust ?? installedPluginTrust(plugin, null)}
          capabilities={plugin.capabilities}
          shortcuts={model.shortcuts}
          replacements={model.replacements}
          editorFileTypes={model.editorFileTypes}
          linkRoutes={model.linkRoutes}
          installed={plugin}
          official={plugin.official}
          publisher={plugin.publisher}
          managedByTeams={plugin.managedByTeams}
          source={plugin.source}
          changed={plugin.needsReconsent}
        />
      )
    }
  }

  if (plugin) {
    return {
      ...none,
      header: (
        <PluginInUseAction pluginKey={plugin.pluginKey} name={name} inUse={inUse} size="sm" />
      ),
      status: plugin.execution === 'data' ? <ContentOnlyNote /> : null,
      body: <UseNowLine pluginKey={plugin.pluginKey} />
    }
  }

  if (!listing || unavailable) {
    return none
  }
  const installing = phase?.kind === 'installing'
  const errorAlert =
    phase?.kind === 'error' ? (
      <PluginDetailAlert
        tone="destructive"
        title={t(
          'auto.components.settings.PluginPageAction.failedTitle',
          'Couldn’t install {{value0}}',
          { value0: name }
        )}
        body={phase.message}
      />
    ) : null

  if (execution === 'data') {
    return {
      ...none,
      header: (
        <Button
          size="sm"
          className="min-w-36"
          disabled={installing || model.disarmed}
          aria-label={t(
            'auto.components.settings.PluginManagerRows.installName',
            'Install {{value0}}',
            { value0: name }
          )}
          onClick={() => void install.install(listing, preview ? { preview } : undefined)}
        >
          {installing ? <Loader2 className="animate-spin" /> : null}
          {installButtonLabel(phase, t)}
        </Button>
      ),
      status: <ContentOnlyNote />,
      body: errorAlert
    }
  }

  // Why the preview: it carries the fingerprint approved, and must be the release shown.
  const armed = preview !== null && !model.disarmed
  const installLabel = t(
    'auto.components.settings.PluginInstallConsent.install',
    'Install & enable'
  )
  return {
    ...none,
    header: (
      <Button
        size="sm"
        className="min-w-36"
        disabled={!armed || installing}
        aria-label={`${installLabel}: ${name}`}
        onClick={() => {
          if (preview && !model.disarmed) {
            void install.install(listing, { preview })
          }
        }}
      >
        {installing ? <Loader2 className="animate-spin" /> : null}
        {installLabel}
      </Button>
    ),
    status: (
      <ConsentReadingStatus
        reading={preview === null && !model.stale}
        failed={model.previewFailed}
        onRetry={model.retryPreview}
      />
    ),
    body: errorAlert,
    // Why only a read trust: before the files are read, the fallback would say "Content only".
    consentTrust: preview !== null && !model.stale ? trust : null,
    consent: (
      <PluginInstallConsent
        trust={trust ?? installedPluginTrust({ panels: [], hasWorker: false }, null)}
        capabilities={model.capabilities}
        shortcuts={model.shortcuts}
        replacements={model.replacements}
        editorFileTypes={model.editorFileTypes}
        linkRoutes={model.linkRoutes}
        reading={preview === null && !model.stale}
        stale={model.stale}
        failed={model.previewFailed}
        onRetry={model.retryPreview}
        installed={null}
        official={listing.official}
        publisher={entry.publisher ?? ''}
        managedByTeams={listing.managedByTeams}
        changed={false}
      />
    )
  }
}
