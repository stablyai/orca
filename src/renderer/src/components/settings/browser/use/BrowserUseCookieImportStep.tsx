import { useState } from 'react'
import { Import, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '../../../ui/button'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { StepBadge } from '../../setup-guide/SetupStepBadge'
import { getBrowserUsePaneSearchEntries } from './browser-use-search'
import { useTranslate } from '@/i18n/use-translate'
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
}: BrowserUseCookieImportStepProps): React.JSX.Element {
  const t = useTranslate()
  const [importProfileId, setImportProfileId] = useState<string | null>(null)
  const [preparing, setPreparing] = useState(false)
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
          "Bring your existing logins into Orca so agents can reach authenticated pages. Imports into {{profile}}, the profile this repo's new tabs use.",
          { profile: profileLabel }
        )
      : reason === 'workspace'
        ? t(
            'settings.browserUse.importIntoWorkspace',
            "Bring your existing logins into Orca so agents can reach authenticated pages. Imports into {{profile}}, the profile this workspace's new tabs use.",
            { profile: profileLabel }
          )
        : reason === 'new-tabs'
          ? t(
              'settings.browserUse.importIntoNewTabs',
              'Bring your existing logins into Orca so agents can reach authenticated pages. Imports into {{profile}}, the profile new tabs use.',
              { profile: profileLabel }
            )
          : t(
              'settings.browserUse.importIntoProfile',
              'Bring your existing logins into Orca so agents can reach authenticated pages. Imports into {{profile}}.',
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
      <div className="flex items-start gap-3">
        <StepBadge index={2} state={cookiesImported ? 'done' : busy ? 'in-progress' : 'pending'} />
        <div className="min-w-0 flex-1 space-y-1">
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
          className="gap-1.5"
          onClick={() => void openImport()}
        >
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Import className="size-3.5" />}
          <span className="group-data-[compact]/settings-shell:min-w-0 group-data-[compact]/settings-shell:truncate">
            {cookiesImported
              ? t('auto.components.settings.BrowserUsePane.0462565413', 'Re-import')
              : t('auto.components.settings.BrowserUsePane.2ccfc9cff8', 'Import')}
          </span>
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
