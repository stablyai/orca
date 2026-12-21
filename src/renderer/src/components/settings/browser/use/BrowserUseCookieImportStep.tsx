import { useState } from 'react'
import { Import, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '../../../ui/button'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { StepBadge } from '../../setup-guide/SetupStepBadge'
import { getBrowserUsePaneSearchEntries } from './browser-use-search'
import { useTranslate } from '@/i18n/use-translate'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../../../../shared/orca-profiles/orca-cloud-team-policy'
import { BrowserDataImportDialog } from '../../../browser-pane/import/BrowserDataImportDialog'
import type { BrowserImportDestinationRoute } from '../../../browser-pane/import/browser-data-import-model'
import type { BrowserUseImportReason } from './browser-use-import-target'

type BrowserUseCookieImportStepProps = {
  cookiesImported: boolean
  isImporting: boolean
  profileLabel: string
  reason: BrowserUseImportReason
  /** Resolves the import's profile id, making the workspace's own profile first if needed; null on failure. */
  prepareImport: () => Promise<string | null>
  sourceLabel: string | null
  destinationRoute?: BrowserImportDestinationRoute
  onConfigureMoreBrowsers?: () => void
}

export function BrowserUseCookieImportStep({
  cookiesImported,
  isImporting,
  profileLabel,
  reason,
  prepareImport,
  sourceLabel,
  destinationRoute,
  onConfigureMoreBrowsers
}: BrowserUseCookieImportStepProps): React.JSX.Element | null {
  const t = useTranslate()
  const cookieImportBlocked = useOrcaTeamFeatureBlocked(
    ORCA_CLOUD_TEAM_POLICY_FLAGS.browserCookieImport
  )
  const [importProfileId, setImportProfileId] = useState<string | null>(null)
  const [preparing, setPreparing] = useState(false)
  if (cookieImportBlocked) {
    return null
  }
  const busy = isImporting || preparing

  const openImport = async (): Promise<void> => {
    setPreparing(true)
    const profileId = await prepareImport().catch(() => null)
    setPreparing(false)
    if (profileId) {
      setImportProfileId(profileId)
    } else {
      toast.error(
        t('settings.browserUse.importProfileFailed', "Couldn't create {{profile}}. Try again.", {
          profile: profileLabel
        })
      )
    }
  }

  const description =
    reason === 'repo'
      ? t(
          'settings.browserUse.importIntoRepo',
          'Import logins into {{profile}} so agents can use them in this repository’s new tabs.',
          { profile: profileLabel }
        )
      : reason === 'workspace'
        ? t(
            'settings.browserUse.importIntoWorkspace',
            'Import logins into {{profile}} so agents can use them in this workspace’s new tabs.',
            { profile: profileLabel }
          )
        : reason === 'new-tabs'
          ? t(
              'settings.browserUse.importIntoNewTabs',
              'Import logins into {{profile}} so agents can use them in new tabs.',
              { profile: profileLabel }
            )
          : t(
              'settings.browserUse.importIntoProfile',
              'Import logins into {{profile}} so agents can use them.',
              { profile: profileLabel }
            )

  return (
    <SearchableSetting
      title={t('auto.components.settings.BrowserUsePane.b3e79d1c51', 'Import browser cookies')}
      description={t(
        'auto.components.settings.BrowserUsePane.af8c83ed61',
        'Import cookies from Chrome, Edge, or other browsers so agents can reuse your logins.'
      )}
      keywords={getBrowserUsePaneSearchEntries()[1].keywords}
      className="rounded-xl border border-border/60 bg-card/50 p-4"
    >
      <div className="flex flex-wrap items-start gap-3">
        <StepBadge index={2} state={cookiesImported ? 'done' : busy ? 'in-progress' : 'pending'} />
        <div className="min-w-0 grow basis-40 space-y-1">
          <p className="text-sm font-medium">
            {t('auto.components.settings.BrowserUsePane.b3e79d1c51', 'Import browser cookies')}
          </p>
          <p className="text-xs text-muted-foreground">{description}</p>
          {sourceLabel ? (
            <p className="text-2xs text-muted-foreground">
              {t(
                'auto.components.settings.BrowserUsePane.112f70adc4',
                'Last imported from {{value0}}',
                { value0: sourceLabel }
              )}
            </p>
          ) : null}
          {onConfigureMoreBrowsers ? (
            <button
              type="button"
              onClick={onConfigureMoreBrowsers}
              className="text-2xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
            >
              {t('auto.components.settings.BrowserUsePane.67d9a53f47', 'Manage profiles')}
            </button>
          ) : null}
        </div>
        <Button
          type="button"
          variant={cookiesImported ? 'outline' : 'default'}
          size="sm"
          disabled={busy}
          className="ml-auto"
          onClick={() => void openImport()}
        >
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Import className="size-3.5" />}
          {cookiesImported
            ? t('auto.components.settings.BrowserUsePane.0462565413', 'Re-import')
            : t('auto.components.settings.BrowserUsePane.2ccfc9cff8', 'Import')}
        </Button>
      </div>
      <BrowserDataImportDialog
        open={importProfileId !== null}
        onOpenChange={(open) => {
          if (!open) {
            setImportProfileId(null)
          }
        }}
        profileId={importProfileId ?? 'default'}
        destinationRoute={destinationRoute}
      />
    </SearchableSetting>
  )
}
