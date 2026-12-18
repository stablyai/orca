import { useCallback, useState } from 'react'
import { Import, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { useTopoTeamFeatureBlocked } from '@/lib/topo-team-policy'
import { TOPO_CLOUD_TEAM_POLICY_FLAGS } from '../../../../../../shared/topo-profiles/topo-cloud-team-policy'
import { BrowserDataImportDialog } from '../../import/BrowserDataImportDialog'
import { shouldShowBrowserImportHint } from './browser-import-hint-visibility'
import {
  useBrowserPageCookieImport,
  type BrowserClientHostedCookieImportPage
} from './use-browser-page-cookie-import'
import { appStoreActions } from '@/store/actions'

type BrowserImportHintButtonProps = {
  profileId: string | null
  worktreeId: string
  /** Set on a server's page this desktop hosts. */
  clientHostedPage?: BrowserClientHostedCookieImportPage | null
}

export function BrowserImportHintButton({
  profileId,
  worktreeId,
  clientHostedPage = null
}: BrowserImportHintButtonProps): React.JSX.Element | null {
  const t = useTranslate()
  const cookieImportBlocked = useTopoTeamFeatureBlocked(
    TOPO_CLOUD_TEAM_POLICY_FLAGS.browserCookieImport
  )
  const { pageRoute, detectedBrowsers, detectedBrowsersLoaded, fetchDetectedBrowsers } =
    useBrowserPageCookieImport(worktreeId, clientHostedPage)
  const [open, setOpen] = useState(false)
  const browserImportHintHidden = useAppStoreKey('browserImportHintHidden')
  const persistedUIReady = useAppStoreKey('persistedUIReady')
  const setBrowserImportHintHidden = appStoreActions.setBrowserImportHintHidden

  const effectiveProfileId = profileId ?? 'default'
  const shouldShow = shouldShowBrowserImportHint({
    persistedUIReady,
    browserImportHintHidden
  })

  const handleFetchBrowsers = useCallback(() => {
    void fetchDetectedBrowsers()
  }, [fetchDetectedBrowsers])

  if (cookieImportBlocked || !shouldShow) {
    return null
  }

  return (
    <>
      <div className="inline-flex items-center gap-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-contextual-tour-target="browser-import-hint"
          onClick={() => setOpen(true)}
        >
          <Import />
          {t(
            'auto.components.browser.pane.BrowserImportHintButton.4f5ffaa6a1',
            'Import browser data'
          )}
        </Button>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={t(
                'auto.components.browser.pane.BrowserImportHintButton.05e675fe96',
                'Hide Hint'
              )}
              onClick={() => setBrowserImportHintHidden(true)}
            >
              <X className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {t('auto.components.browser.pane.BrowserImportHintButton.05e675fe96', 'Hide Hint')}
          </TooltipContent>
        </Tooltip>
      </div>
      <BrowserDataImportDialog
        open={open}
        onOpenChange={setOpen}
        profileId={effectiveProfileId}
        detectedBrowsers={detectedBrowsers}
        detectedBrowsersLoaded={detectedBrowsersLoaded}
        onFetchDetectedBrowsers={handleFetchBrowsers}
        pageRoute={pageRoute}
      />
    </>
  )
}
