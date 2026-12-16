import { useId, useState } from 'react'
import { FileUp, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type { BrowserCookieFileImportTarget } from '@/store/slices/browser/profiles/browser-profile-slice-contract'
import type { BrowserPageCookieImportRoute } from '@/store/slices/browser/browser-slice-contract'
import type {
  BrowserDataImportCategoryResults,
  BrowserDataImportSelection
} from '../../../../../shared/browser/import/browser-data-import-types'
import { BrowserCookieImportSitePicker } from './BrowserCookieImportSitePicker'
import { BrowserDataImportCategoryList } from './BrowserDataImportCategoryList'
import { BrowserDataImportResultsCard } from './BrowserDataImportResultsCard'
import { BrowserDataImportSourceSelect } from './BrowserDataImportSourceSelect'
import type {
  BrowserImportDestinationRoute,
  DetectedImportBrowser
} from './browser-data-import-model'
import { useBrowserDataImport } from './use-browser-data-import'

export type BrowserDataImportDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  profileId: string
  /** Omit in Settings callers to read `detectedBrowsers` from the store only while open. */
  detectedBrowsers?: readonly DetectedImportBrowser[]
  detectedBrowsersLoaded?: boolean
  onFetchDetectedBrowsers?: () => void
  pageRoute?: BrowserPageCookieImportRoute
  /** Reads the opening page's site (registrable domain) once, offered as "only this site". */
  readPageSite?: () => string | null
  destinationRoute?: BrowserImportDestinationRoute
  initialCategories?: Partial<BrowserDataImportSelection>
  onImportCookieFile?: (target: BrowserCookieFileImportTarget) => Promise<void> | void
  onCompleted?: (results: BrowserDataImportCategoryResults) => void
  /** Explicit connected element to focus when the dialog closes (for menu-item openers that unmount). */
  returnFocusRef?: React.RefObject<HTMLElement | null>
}

/** Returns null while closed so tabs, new-tab hints, and profile rows carry zero idle dialog cost. */
export function BrowserDataImportDialog(
  props: BrowserDataImportDialogProps
): React.JSX.Element | null {
  return props.open ? <BrowserDataImportDialogOpen {...props} /> : null
}

function BrowserDataImportDialogOpen(props: BrowserDataImportDialogProps): React.JSX.Element {
  const { returnFocusRef } = props
  const t = useTranslate()
  const idPrefix = useId()
  const [opener] = useState<HTMLElement | null>(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null
  )
  const {
    phase,
    results,
    summarySource,
    historyMergedCount,
    topError,
    hasRetryableError,
    options,
    selectedOption,
    detectedBrowsersLoaded,
    setSelectedKey,
    supportsChromium,
    cookiesOnlyRemote,
    remoteHostLabel,
    destinationProfile,
    effectiveSelection,
    activeCategories,
    setSelection,
    detectedHost,
    siteScope,
    canImport,
    closeIfIdle,
    handleImportFile,
    retry,
    submit
  } = useBrowserDataImport(props)

  return (
    <Dialog open onOpenChange={closeIfIdle}>
      <DialogContent
        className="sm:max-w-md"
        data-testid="browser-data-import-dialog"
        scrollable
        busy={phase === 'importing'}
        showCloseButton={phase !== 'importing'}
        onCloseAutoFocus={(event) => {
          const target = returnFocusRef?.current?.isConnected
            ? returnFocusRef.current
            : opener?.isConnected
              ? opener
              : null
          if (target) {
            event.preventDefault()
            target.focus()
          }
        }}
      >
        {phase === 'complete' && results ? (
          <>
            <DialogHeader>
              <DialogTitle>{t('browser.import.completeTitle', 'Import complete')}</DialogTitle>
              <DialogDescription>
                {summarySource
                  ? t('browser.import.completeSubtitle', 'Summary for {{browser}}', {
                      browser: summarySource.browserLabel
                    })
                  : t('browser.import.completeSubtitleGeneric', 'Review the import results below')}
              </DialogDescription>
            </DialogHeader>
            {topError ? <p className="text-xs text-destructive wrap-anywhere">{topError}</p> : null}
            <BrowserDataImportResultsCard
              results={results}
              historyMergedCount={historyMergedCount}
            />
            <DialogFooter>
              {hasRetryableError ? (
                <Button type="button" variant="secondary" size="sm" onClick={() => void retry()}>
                  {t('browser.import.retry', 'Retry')}
                </Button>
              ) : null}
              <Button type="button" size="sm" onClick={() => closeIfIdle(false)}>
                {t('browser.import.done', 'Done')}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t('browser.import.title', 'Import from your browser')}</DialogTitle>
              <DialogDescription className="wrap-anywhere">
                {remoteHostLabel && destinationProfile
                  ? t(
                      'browser.import.destinationHost',
                      'Import into the {{profile}} profile for {{host}}.',
                      {
                        profile: destinationProfile,
                        host: remoteHostLabel
                      }
                    )
                  : remoteHostLabel
                    ? t('browser.import.cookiesHost', 'Imports into {{host}}', {
                        host: remoteHostLabel
                      })
                    : destinationProfile
                      ? t(
                          'browser.import.destinationLocal',
                          'Import into the {{profile}} profile on this computer.',
                          {
                            profile: destinationProfile
                          }
                        )
                      : t(
                          'browser.import.subtitle',
                          'Choose data to bring over to the built-in browser'
                        )}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3">
              <BrowserDataImportSourceSelect
                options={options}
                sourceHost={detectedHost?.machine === 'remote' ? detectedHost.hostLabel : null}
                detectorUnavailable={cookiesOnlyRemote && !detectedHost}
                selectedOption={selectedOption}
                detectedBrowsersLoaded={detectedBrowsersLoaded}
                disabled={phase === 'importing'}
                onSelectKey={setSelectedKey}
              />

              <BrowserDataImportCategoryList
                idPrefix={idPrefix}
                hasSource={Boolean(selectedOption)}
                supportsChromium={supportsChromium}
                cookiesOnlyRemote={cookiesOnlyRemote}
                cookiesHostLabel={remoteHostLabel}
                importing={phase === 'importing'}
                effectiveSelection={effectiveSelection}
                activeCategories={activeCategories}
                onToggle={(category, next) =>
                  setSelection((prev) => ({ ...prev, [category]: next }))
                }
                cookiesDetail={
                  selectedOption ? (
                    <BrowserCookieImportSitePicker
                      key={selectedOption.key}
                      source={selectedOption}
                      detectedHost={detectedHost}
                      siteScope={siteScope}
                      disabled={phase === 'importing'}
                    />
                  ) : null
                }
                cookiesSummary={
                  siteScope.scope.mode === 'chosen'
                    ? t('browser.cookieRefresh.rowSiteCount', '{{count}} sites', {
                        count: siteScope.scope.sites.length,
                        defaultValue_one: '{{count}} site'
                      })
                    : ((siteScope.scope.mode === 'page' ? siteScope.pageSite : null) ??
                      t('browser.import.sites.all', 'All sites'))
                }
              />

              {topError ? (
                <p className="text-xs text-destructive wrap-anywhere">{topError}</p>
              ) : null}
            </div>

            <DialogFooter className="flex-row items-center justify-between sm:justify-between">
              <Button
                type="button"
                variant="ghost-muted"
                size="xs"
                disabled={
                  phase === 'importing' || (cookiesOnlyRemote && detectedHost?.machine !== 'client')
                }
                onClick={() => void handleImportFile()}
              >
                <FileUp className="size-3.5" />
                {t('browser.import.fromFile', 'Cookie file…')}
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={phase === 'importing'}
                  onClick={() => closeIfIdle(false)}
                >
                  {t('browser.import.cancel', 'Cancel')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  autoFocus
                  disabled={!canImport || phase === 'importing'}
                  onClick={() => void submit()}
                >
                  {phase === 'importing' ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
                      {t('browser.import.importing', 'Importing…')}
                    </>
                  ) : (
                    t('browser.import.submit', 'Import')
                  )}
                </Button>
              </div>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
