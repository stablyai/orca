import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { FileUp, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { browserCookieImportFailureText } from '@/lib/browser/cookies/browser-cookie-import-error-copy'
import { emitBrowserCookieImportToast } from '@/lib/browser/cookies/browser-cookie-import-toast'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { BrowserPageCookieImportRoute } from '@/store/slices/browser/browser-slice-contract'
import type {
  BrowserDataImportCategoryResults,
  BrowserDataImportSelection
} from '../../../../../shared/browser/import/browser-data-import-types'
import { BrowserCookieImportSitePicker } from './BrowserCookieImportSitePicker'
import { useBrowserCookieImportSiteScope } from './browser-cookie-import-site-scope'
import { BrowserDataImportCategoryList } from './BrowserDataImportCategoryList'
import { BrowserDataImportResultsCard } from './BrowserDataImportResultsCard'
import { BrowserDataImportSourceSelect } from './BrowserDataImportSourceSelect'
import {
  DEFAULT_BROWSER_IMPORT_SELECTION,
  buildBrowserImportSourceOptions,
  defaultBrowserImportSourceOption,
  effectiveImportCategories,
  failedCategoriesFromResults,
  hasAnyCategorySelected,
  resolveActiveOrcaProfileAccountEmail,
  supportsChromiumOnlyCategories,
  type BrowserImportDestinationRoute,
  type BrowserImportRun,
  type BrowserImportSourceOption,
  type DetectedImportBrowser
} from '@/lib/browser/cookies/browser-data-import-model'
import { runBrowserDataImport } from './browser-data-import-runner'

const EMPTY_BROWSERS: readonly DetectedImportBrowser[] = []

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
  onImportCookieFile?: () => Promise<void> | void
  onCompleted?: (results: BrowserDataImportCategoryResults) => void
  /** Explicit connected element to focus when the dialog closes (for menu-item openers that unmount). */
  returnFocusRef?: React.RefObject<HTMLElement | null>
}

type DialogPhase = 'configure' | 'importing' | 'complete'

/** Returns null while closed so tabs, new-tab hints, and profile rows carry zero idle dialog cost. */
export function BrowserDataImportDialog(
  props: BrowserDataImportDialogProps
): React.JSX.Element | null {
  return props.open ? <BrowserDataImportDialogOpen {...props} /> : null
}

function BrowserDataImportDialogOpen({
  onOpenChange,
  profileId,
  detectedBrowsers: propBrowsers,
  detectedBrowsersLoaded: propLoaded,
  onFetchDetectedBrowsers,
  pageRoute,
  readPageSite,
  destinationRoute,
  initialCategories,
  onImportCookieFile,
  onCompleted,
  returnFocusRef
}: BrowserDataImportDialogProps): React.JSX.Element {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const idPrefix = useId()
  const [opener] = useState<HTMLElement | null>(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null
  )

  const storeBrowsers = useAppStoreKey('detectedBrowsers', (detectedBrowsers) =>
    propBrowsers ? null : detectedBrowsers
  )
  const storeLoaded = useAppStoreKey('detectedBrowsersLoaded', (detectedBrowsersLoaded) =>
    propBrowsers ? true : detectedBrowsersLoaded
  )
  const sourceMachine = useAppStoreKey('detectedBrowsersHost', (host) =>
    propBrowsers ? undefined : host?.machine
  )
  const activeProfileAccount = useAppStore(resolveActiveOrcaProfileAccountEmail)
  const detectedBrowsers = propBrowsers ?? storeBrowsers ?? EMPTY_BROWSERS
  const detectedBrowsersLoaded = propLoaded ?? storeLoaded

  const route = pageRoute && pageRoute.kind !== 'local' ? pageRoute : destinationRoute
  const cookiesOnlyRemote = route?.kind === 'client-host' || route?.kind === 'remote-runtime'
  const sshTargetId = route?.kind === 'ssh' ? route.sshTargetId : undefined
  const remoteHostLabel = route && route.kind !== 'local' ? route.hostLabel : null

  const options = useMemo(
    () => buildBrowserImportSourceOptions(detectedBrowsers, sourceMachine),
    [detectedBrowsers, sourceMachine]
  )

  const [selectedKey, setSelectedKey] = useState<string>('')
  const [selection, setSelection] = useState<BrowserDataImportSelection>(() => ({
    ...DEFAULT_BROWSER_IMPORT_SELECTION,
    ...initialCategories
  }))
  const [phase, setPhase] = useState<DialogPhase>('configure')
  const [activeCategories, setActiveCategories] = useState<BrowserDataImportSelection>(
    DEFAULT_BROWSER_IMPORT_SELECTION
  )
  const [results, setResults] = useState<BrowserDataImportCategoryResults | null>(null)
  // Retry reuses the source and sites of the run it retries, even if the source list changed.
  const [activeRun, setActiveRun] = useState<BrowserImportRun | null>(null)
  const [historyMergedCount, setHistoryMergedCount] = useState<number | null>(null)
  const [topError, setTopError] = useState<string | null>(null)

  const fetchCallbackRef = useRef(onFetchDetectedBrowsers)
  const [searchFailed, setSearchFailed] = useState(false)

  const searchForBrowsers = useCallback(async (): Promise<void> => {
    if (fetchCallbackRef.current) {
      fetchCallbackRef.current()
      return
    }
    setSearchFailed(false)
    await useAppStore.getState().fetchDetectedBrowsers()
    // Settling without a result means the search itself never ran.
    if (mountedRef.current && !useAppStore.getState().detectedBrowsersLoaded) {
      setSearchFailed(true)
    }
  }, [mountedRef])

  useEffect(() => {
    void searchForBrowsers()
  }, [searchForBrowsers])

  const selectedOption =
    phase === 'importing' && activeRun
      ? activeRun.source
      : (options.find((opt) => opt.key === selectedKey) ??
        defaultBrowserImportSourceOption(detectedBrowsers, options, activeProfileAccount))
  const supportsChromium = selectedOption
    ? supportsChromiumOnlyCategories(selectedOption.browserFamily)
    : false
  const effectiveSelection = effectiveImportCategories(
    selection,
    selectedOption?.browserFamily ?? null,
    cookiesOnlyRemote
  )
  const siteScope = useBrowserCookieImportSiteScope(readPageSite, selectedOption?.key ?? null)
  const chosenSites = siteScope.sites(effectiveSelection.cookies)
  const canImport = Boolean(
    selectedOption &&
    hasAnyCategorySelected(effectiveSelection) &&
    (chosenSites === undefined || chosenSites.length > 0)
  )
  const retrySelection = failedCategoriesFromResults(results)
  const hasRetryableError = hasAnyCategorySelected(retrySelection)

  const closeIfIdle = (nextOpen: boolean): void => {
    if (nextOpen || phase !== 'importing') {
      onOpenChange(nextOpen)
    }
  }

  const summarySource = activeRun?.source ?? selectedOption

  const runCategories = async (
    categoriesToRun: BrowserDataImportSelection,
    source: BrowserImportSourceOption | null,
    sites: string[] | undefined
  ): Promise<void> => {
    if (!source || !hasAnyCategorySelected(categoriesToRun)) {
      return
    }
    setActiveRun({ source, sites })
    setPhase('importing')
    setActiveCategories(categoriesToRun)
    setTopError(null)

    try {
      const outcome = await runBrowserDataImport({
        profileId,
        option: source,
        categoriesToRun,
        existingResults: results,
        existingHistoryMergedCount: historyMergedCount,
        pageRoute,
        sshTargetId,
        cookiesOnlyRemote,
        sites: categoriesToRun.cookies ? sites : undefined
      })
      if (!mountedRef.current) {
        return
      }
      setResults(outcome.results)
      setHistoryMergedCount(outcome.historyMergedCount)
      setPhase('complete')
      onCompleted?.(outcome.results)
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setTopError(error instanceof Error && error.message ? error.message : String(error))
      // Only a source whose computer is no longer the target throws here, so choose again from a new list.
      setPhase(results && !source.machine ? 'complete' : 'configure')
      if (source.machine) {
        void searchForBrowsers()
      }
    }
  }

  const handleImportFile = async (): Promise<void> => {
    if (onImportCookieFile) {
      closeIfIdle(false)
      await onImportCookieFile()
      return
    }
    closeIfIdle(false)
    const fileResult = await useAppStore.getState().importCookiesToProfile(profileId, pageRoute)
    if (fileResult.ok) {
      emitBrowserCookieImportToast(
        fileResult.summary,
        t('browser.import.fileImported', 'Imported {{count}} cookies from file.', {
          count: fileResult.summary.importedCookies,
          defaultValue_one: 'Imported {{count}} cookie from file.'
        }),
        fileResult
      )
    } else if (fileResult.reason !== 'canceled') {
      toast.error(browserCookieImportFailureText(fileResult))
    }
  }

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
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    void runCategories(retrySelection, summarySource, activeRun?.sites)
                  }
                >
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
                searchFailed={searchFailed}
                onRetrySearch={() => void searchForBrowsers()}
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
                  onClick={() =>
                    void runCategories(effectiveSelection, selectedOption, chosenSites)
                  }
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
