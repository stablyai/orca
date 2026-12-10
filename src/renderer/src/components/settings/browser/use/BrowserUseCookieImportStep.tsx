import { useState } from 'react'
import { Import, Loader2 } from 'lucide-react'
import { Button } from '../../../ui/button'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { StepBadge } from '../../setup-guide/SetupStepBadge'
import { getBrowserUsePaneSearchEntries } from './browser-use-search'
import { useTranslate } from '@/i18n/use-translate'
import { BrowserDataImportDialog } from '../../../browser-pane/import/BrowserDataImportDialog'
import type { BrowserImportDestinationRoute } from '../../../browser-pane/import/browser-data-import-model'

type BrowserUseCookieImportStepProps = {
  cookiesImported: boolean
  isImportingDefault: boolean
  sourceLabel: string | null
  destinationRoute?: BrowserImportDestinationRoute
  onConfigureMoreBrowsers?: () => void
}

export function BrowserUseCookieImportStep({
  cookiesImported,
  isImportingDefault,
  sourceLabel,
  destinationRoute,
  onConfigureMoreBrowsers
}: BrowserUseCookieImportStepProps): React.JSX.Element {
  const t = useTranslate()
  const [importOpen, setImportOpen] = useState(false)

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
        <StepBadge
          index={2}
          state={cookiesImported ? 'done' : isImportingDefault ? 'in-progress' : 'pending'}
        />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-sm font-medium">
            {t('auto.components.settings.BrowserUsePane.b3e79d1c51', 'Import browser cookies')}
          </p>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.BrowserUsePane.72d4815523',
              'Bring your existing logins into Orca so agents can reach authenticated pages. Imports into the default profile.'
            )}
          </p>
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
          disabled={isImportingDefault}
          className="gap-1.5"
          onClick={() => setImportOpen(true)}
        >
          {isImportingDefault ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Import className="size-3.5" />
          )}
          {cookiesImported
            ? t('auto.components.settings.BrowserUsePane.0462565413', 'Re-import')
            : t('auto.components.settings.BrowserUsePane.2ccfc9cff8', 'Import')}
        </Button>
      </div>
      <BrowserDataImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        profileId="default"
        destinationRoute={destinationRoute}
      />
    </SearchableSetting>
  )
}
