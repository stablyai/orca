import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { browserCookieImportFailureText } from '@/lib/browser/cookies/browser-cookie-import-error-copy'
import { emitBrowserCookieImportToast } from '@/lib/browser/cookies/browser-cookie-import-toast'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { BrowserPageCookieImportRoute } from '@/store/slices/browser/browser-slice-contract'
import type {
  BrowserDataImportCategoryResults,
  BrowserDataImportSelection
} from '../../../../../shared/browser/import/browser-data-import-types'
import { useBrowserCookieImportSiteScope } from './browser-cookie-import-site-scope'
import {
  DEFAULT_BROWSER_IMPORT_SELECTION,
  buildBrowserImportSourceOptions,
  defaultBrowserImportSourceOption,
  effectiveImportCategories,
  failedCategoriesFromResults,
  hasAnyCategorySelected,
  supportsChromiumOnlyCategories,
  type BrowserImportDestinationRoute,
  type BrowserImportRun,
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

export function useBrowserDataImport(
  {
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
    onCompleted
  }: BrowserDataImportDialogProps,
  activeProfileAccount: string | null
) {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const storeBrowsers = useAppStoreKey('detectedBrowsers', (detectedBrowsers) =>
    propBrowsers ? null : detectedBrowsers
  )
  const storeLoaded = useAppStoreKey('detectedBrowsersLoaded', (detectedBrowsersLoaded) =>
    propBrowsers ? true : detectedBrowsersLoaded
  )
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
  // Retry reuses the source and sites of the run it retries, even if the source list changed.
  const [activeRun, setActiveRun] = useState<BrowserImportRun | null>(null)
  const [historyMergedCount, setHistoryMergedCount] = useState<number | null>(null)
  const [topError, setTopError] = useState<string | null>(null)

  const fetchCallbackRef = useRef(onFetchDetectedBrowsers)

  useEffect(() => {
    if (fetchCallbackRef.current) {
      fetchCallbackRef.current()
    } else {
      void appStoreActions.fetchDetectedBrowsers()
    }
  }, [])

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
    const fileResult = await appStoreActions.importCookiesToProfile(profileId, pageRoute)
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

  return {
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
    retry: () => runCategories(retrySelection, summarySource, activeRun?.sites),
    submit: () => runCategories(effectiveSelection, selectedOption, chosenSites)
  }
}
