import { useId, useState } from 'react'
import { FileUp, Loader2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useAppStore } from '@/store/index'
import { resolveActiveOrcaProfileAccountEmail } from './browser-data-import-model'
import { BrowserDataImportCategoryList } from './BrowserDataImportCategoryList'
import { BrowserDataImportResultsCard } from './BrowserDataImportResultsCard'
import { BrowserDataImportSourceSelect } from './BrowserDataImportSourceSelect'
import { BrowserCookieImportSitePicker } from './BrowserCookieImportSitePicker'
import { useBrowserDataImport, type BrowserDataImportDialogProps } from './use-browser-data-import'

export type { BrowserDataImportDialogProps } from './use-browser-data-import'

/** Returns null while closed so tabs, new-tab hints, and profile rows carry zero idle dialog cost. */
export function BrowserDataImportDialog(
  props: BrowserDataImportDialogProps
): React.JSX.Element | null {
  return props.open ? <BrowserDataImportDialogOpen {...props} /> : null
}

function BrowserDataImportDialogOpen(props: BrowserDataImportDialogProps): React.JSX.Element {
  const t = useTranslate()
  const { returnFocusRef } = props
  const idPrefix = useId()
  const [opener] = useState<HTMLElement | null>(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null
  )

  const activeProfileAccount = useAppStore(resolveActiveOrcaProfileAccountEmail)
  const {
    closeIfIdle,
    phase,
    results,
    summarySource,
    topError,
    historyMergedCount,
    hasRetryableError,
    options,
    selectedOption,
    detectedBrowsersLoaded,
    setSelectedKey,
    supportsChromium,
    cookiesOnlyRemote,
    remoteHostLabel,
    effectiveSelection,
    activeCategories,
    setSelection,
    route,
    siteScope,
    handleImportFile,
    canImport,
    retry,
    submit
  } = useBrowserDataImport(props, activeProfileAccount)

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
          if (!event.defaultPrevented && target) {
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
              <DialogDescription>
                {t('browser.import.subtitle', 'Choose data to bring over to the built-in browser')}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3">
              <BrowserDataImportSourceSelect
                options={options}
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
                      environmentId={route?.kind === 'remote-runtime' ? route.environmentId : null}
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
                disabled={phase === 'importing'}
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
