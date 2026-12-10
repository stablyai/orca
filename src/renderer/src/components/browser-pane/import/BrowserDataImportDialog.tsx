import { useEffect, useId, useMemo, useRef, useState } from 'react'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { browserCookieImportFailureText } from '@/lib/browser/cookies/browser-cookie-import-error-copy'
import { emitBrowserCookieImportToast } from '@/lib/browser/cookies/browser-cookie-import-toast'
import { useAppStore } from '@/store/index'
import type { BrowserPageCookieImportRoute } from '@/store/slices/browser/browser-slice-contract'
import type {
  BrowserDataImportCategoryResults,
  BrowserDataImportSelection
} from '../../../../../shared/browser/import/browser-data-import-types'
import { BrowserBrandIcon } from './BrowserBrandIcon'
import { BrowserDataImportCategoryList } from './BrowserDataImportCategoryList'
import { BrowserDataImportResultsCard } from './BrowserDataImportResultsCard'
import {
  DEFAULT_BROWSER_IMPORT_SELECTION,
  buildBrowserImportSourceOptions,
  defaultBrowserImportSourceOption,
  effectiveImportCategories,
  failedCategoriesFromResults,
  hasAnyCategorySelected,
  supportsChromiumOnlyCategories,
  type BrowserImportDestinationRoute,
  type BrowserImportSourceOption,
  type DetectedImportBrowser
} from './browser-data-import-model'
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

  const storeBrowsers = useAppStore((s) => (propBrowsers ? null : s.detectedBrowsers))
  const storeLoaded = useAppStore((s) => (propBrowsers ? true : s.detectedBrowsersLoaded))
  const detectedBrowsers = propBrowsers ?? storeBrowsers ?? EMPTY_BROWSERS
  const detectedBrowsersLoaded = propLoaded ?? storeLoaded

  const route = pageRoute && pageRoute.kind !== 'local' ? pageRoute : destinationRoute
  const cookiesOnlyRemote = route?.kind === 'client-host' || route?.kind === 'remote-runtime'
  const sshTargetId = route?.kind === 'ssh' ? route.sshTargetId : undefined
  const remoteHostLabel = route && route.kind !== 'local' ? route.hostLabel : null

  const options = useMemo(
    () => buildBrowserImportSourceOptions(detectedBrowsers),
    [detectedBrowsers]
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
  const [activeSource, setActiveSource] = useState<BrowserImportSourceOption | null>(null)
  const [historyMergedCount, setHistoryMergedCount] = useState<number | null>(null)
  const [topError, setTopError] = useState<string | null>(null)

  const fetchCallbackRef = useRef(onFetchDetectedBrowsers)

  useEffect(() => {
    if (fetchCallbackRef.current) {
      fetchCallbackRef.current()
    } else {
      void useAppStore.getState().fetchDetectedBrowsers()
    }
  }, [])

  const selectedOption =
    options.find((opt) => opt.key === selectedKey) ??
    defaultBrowserImportSourceOption(detectedBrowsers, options)
  const supportsChromium = selectedOption
    ? supportsChromiumOnlyCategories(selectedOption.browserFamily)
    : false
  const effectiveSelection = effectiveImportCategories(
    selection,
    selectedOption?.browserFamily ?? null,
    cookiesOnlyRemote
  )
  const canImport = Boolean(selectedOption && hasAnyCategorySelected(effectiveSelection))
  const retrySelection = failedCategoriesFromResults(results)
  const hasRetryableError = hasAnyCategorySelected(retrySelection)

  const closeIfIdle = (nextOpen: boolean): void => {
    if (nextOpen || phase !== 'importing') {
      onOpenChange(nextOpen)
    }
  }

  const summarySource = activeSource ?? selectedOption

  const runCategories = async (
    categoriesToRun: BrowserDataImportSelection,
    source: BrowserImportSourceOption | null
  ): Promise<void> => {
    if (!source || !hasAnyCategorySelected(categoriesToRun)) {
      return
    }
    setActiveSource(source)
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
        cookiesOnlyRemote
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
      setPhase(results ? 'complete' : 'configure')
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
          count: fileResult.summary.importedCookies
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
            {topError ? <p className="text-xs text-destructive">{topError}</p> : null}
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
                  onClick={() => void runCategories(retrySelection, summarySource)}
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
              {options.length > 0 && selectedOption ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-2.5">
                    <span className="w-8 shrink-0 text-xs text-muted-foreground">
                      {t('browser.import.fromLabel', 'From')}
                    </span>
                    <Select
                      value={selectedOption.key}
                      onValueChange={setSelectedKey}
                      disabled={phase === 'importing'}
                    >
                      <SelectTrigger size="sm" className="h-9 flex-1 justify-between">
                        <SelectValue>
                          <span className="flex min-w-0 items-center gap-2">
                            <BrowserBrandIcon family={selectedOption.browserFamily} />
                            <span className="truncate text-xs font-medium text-foreground">
                              {selectedOption.browserLabel}
                            </span>
                            <span className="truncate text-xs text-muted-foreground">
                              {selectedOption.profileName}
                            </span>
                          </span>
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {options.map((opt) => (
                          <SelectItem key={opt.key} value={opt.key}>
                            <span className="flex min-w-0 items-center gap-2">
                              <BrowserBrandIcon family={opt.browserFamily} />
                              <span className="truncate font-medium">{opt.browserLabel}</span>
                              <span className="truncate text-muted-foreground">
                                {opt.profileName}
                              </span>
                              {opt.account ? (
                                <span className="truncate text-2xs text-muted-foreground/80">
                                  · {opt.account}
                                </span>
                              ) : null}
                            </span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <p className="text-xs text-muted-foreground">
                    {t(
                      'browser.import.closeBrowserHint',
                      'Close {{browser}} completely before importing',
                      { browser: selectedOption.browserLabel }
                    )}
                  </p>
                  {cookiesOnlyRemote && remoteHostLabel ? (
                    <p className="text-2xs text-muted-foreground">
                      {t(
                        'browser.import.remoteCookiesOnlyHint',
                        'Cookies import into {{host}}. Passwords, history, and extensions apply to local profiles only.',
                        { host: remoteHostLabel }
                      )}
                    </p>
                  ) : sshTargetId && remoteHostLabel ? (
                    <p className="text-2xs text-muted-foreground">
                      {t(
                        'browser.import.sshDestinationHint',
                        'Cookies import into {{host}}; passwords, history, and extensions save on this device.',
                        { host: remoteHostLabel }
                      )}
                    </p>
                  ) : null}
                </div>
              ) : (
                <div className="rounded-xl border border-border/80 bg-card/60 px-4 py-5 text-center">
                  <p className="text-xs text-muted-foreground">
                    {detectedBrowsersLoaded
                      ? t(
                          'browser.import.noBrowsers',
                          'No supported browsers found on this device.'
                        )
                      : t('browser.import.detectingBrowsers', 'Looking for installed browsers…')}
                  </p>
                </div>
              )}

              <BrowserDataImportCategoryList
                idPrefix={idPrefix}
                hasSource={Boolean(selectedOption)}
                supportsChromium={supportsChromium}
                cookiesOnlyRemote={cookiesOnlyRemote}
                importing={phase === 'importing'}
                effectiveSelection={effectiveSelection}
                activeCategories={activeCategories}
                onToggle={(category, next) =>
                  setSelection((prev) => ({ ...prev, [category]: next }))
                }
              />

              {topError ? <p className="text-xs text-destructive">{topError}</p> : null}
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
                  onClick={() => void runCategories(effectiveSelection, selectedOption)}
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
