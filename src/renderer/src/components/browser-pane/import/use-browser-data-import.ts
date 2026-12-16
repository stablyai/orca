import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { browserCookieImportFailureText } from '@/lib/browser/cookies/browser-cookie-import-error-copy'
import { emitBrowserCookieImportToast } from '@/lib/browser/cookies/browser-cookie-import-toast'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { appStoreActions } from '@/store/actions'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { getBrowserProfileHostId } from '@/store/slices/browser/hosts/browser-host-state'
import { useAppStoreEntry, useAppStoreFields } from '@/store/use-app-store-keys'
import type {
  BrowserCookieFileImportTarget,
  BrowserCookieImportHost,
  BrowserDetection
} from '@/store/slices/browser/profiles/browser-profile-slice-contract'
import { pageCookieImportHostId } from '@/store/slices/browser/profiles/browser-page-cookie-import-route'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { browserCookieImportFailure } from '../../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import { pairingEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type {
  BrowserDataImportCategoryResults,
  BrowserDataImportSelection
} from '../../../../../shared/browser/import/browser-data-import-types'
import type { BrowserDataImportDialogProps } from './BrowserDataImportDialog'
import { useBrowserCookieImportSiteScope } from './browser-cookie-import-site-scope'
import {
  DEFAULT_BROWSER_IMPORT_SELECTION,
  buildBrowserImportSourceOptions,
  defaultBrowserImportSourceOption,
  effectiveImportCategories,
  failedCategoriesFromResults,
  hasAnyCategorySelected,
  resolveActiveOrcaProfileAccountEmail,
  supportsChromiumOnlyCategories,
  type DetectedImportBrowser
} from './browser-data-import-model'
import { runBrowserDataImport, type BrowserImportRun } from './browser-data-import-runner'

const EMPTY_BROWSERS: readonly DetectedImportBrowser[] = []
type DialogPhase = 'configure' | 'importing' | 'complete'

function fileImportTarget({
  profileId,
  pageRoute,
  destinationRoute
}: BrowserDataImportDialogProps): BrowserCookieFileImportTarget {
  const route = pageRoute ?? destinationRoute
  const environmentId =
    route?.kind === 'client-host' || route?.kind === 'remote-runtime' ? route.environmentId : null
  return {
    profileId,
    pageRoute,
    hostId:
      route?.kind === 'remote-runtime'
        ? toRuntimeExecutionHostId(route.environmentId)
        : (pageCookieImportHostId(route) ?? LOCAL_EXECUTION_HOST_ID),
    pairingRevision: environmentId
      ? (getRuntimeEnvironmentRevision(pairingEnvironmentId(environmentId)) ?? null)
      : null
  }
}

export function useBrowserDataImport(props: BrowserDataImportDialogProps) {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const { onOpenChange, initialCategories, onCompleted, readPageSite } = props
  const [{ profileId, pageRoute, destinationRoute, onFetchDetectedBrowsers }] = useState(
    () => props
  )
  const route = pageRoute ?? destinationRoute
  const [fileTarget] = useState(() => fileImportTarget(props))
  const profileLabel = useAppStoreEntry(
    'browserSessionProfilesByHostId',
    getBrowserProfileHostId(fileTarget.hostId),
    (profiles) => profiles?.find((profile) => profile.id === profileId)?.label
  )
  const [openingLabel] = useState(profileLabel)
  const [pageHost] = useState<BrowserCookieImportHost | null>(() =>
    pageRoute?.kind === 'client-host'
      ? {
          machine: 'client',
          environmentId: pageRoute.environmentId,
          hostLabel: pageRoute.hostLabel,
          pairingRevision: fileTarget.pairingRevision
        }
      : null
  )
  // Keep the list and its detector together for this dialog, including across background re-detection.
  const [detection, setDetection] = useState<BrowserDetection | null>(null)
  const supplied = route?.kind !== 'remote-runtime' && props.detectedBrowsers !== undefined
  useEffect(() => {
    if (supplied) {
      onFetchDetectedBrowsers?.()
      return
    }
    let current = true
    void appStoreActions.fetchDetectedBrowsers().then((result) => {
      if (current) {
        setDetection(result)
      }
    })
    return () => {
      current = false
    }
  }, [onFetchDetectedBrowsers, supplied])
  const activeProfileAccount = useAppStoreFields(
    ['orcaProfileAuthStatus', 'activeOrcaProfileId', 'orcaProfiles'],
    resolveActiveOrcaProfileAccountEmail
  )
  const detector = detection?.detectedBrowsersHost
  const matchesDestination =
    route?.kind === 'remote-runtime'
      ? detector?.environmentId === route.environmentId &&
        detector.pairingRevision === fileTarget.pairingRevision
      : !detector
  const detectedHost = pageHost ?? (matchesDestination ? detector : null) ?? null
  const detectedBrowsers =
    (supplied ? props.detectedBrowsers : matchesDestination ? detection?.detectedBrowsers : null) ??
    EMPTY_BROWSERS
  const detectedBrowsersLoaded = supplied
    ? (props.detectedBrowsersLoaded ?? true)
    : detection !== null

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

  const selectedOption =
    phase === 'importing' && activeRun
      ? activeRun.option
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

  const summarySource = activeRun?.option ?? selectedOption

  const runCategories = async (
    categoriesToRun: BrowserDataImportSelection,
    run: BrowserImportRun | null
  ): Promise<void> => {
    if (!run || !hasAnyCategorySelected(categoriesToRun)) {
      return
    }
    setActiveRun(run)
    setPhase('importing')
    setActiveCategories(categoriesToRun)
    setTopError(null)

    try {
      const outcome = await runBrowserDataImport({
        ...run,
        categoriesToRun,
        existingResults: results,
        existingHistoryMergedCount: historyMergedCount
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
    const current = fileImportTarget(props)
    closeIfIdle(false)
    if (
      current.profileId !== profileId ||
      current.hostId !== fileTarget.hostId ||
      current.pageRoute?.kind !== pageRoute?.kind ||
      (pageRoute?.kind === 'client-host' &&
        current.pageRoute?.kind === 'client-host' &&
        current.pageRoute.browserPageId !== pageRoute.browserPageId)
    ) {
      toast.error(browserCookieImportFailureText(browserCookieImportFailure('pageChanged')))
      return
    }
    if (current.pairingRevision !== fileTarget.pairingRevision) {
      toast.error(browserCookieImportFailureText(browserCookieImportFailure('serverRepaired')))
      return
    }
    if (props.onImportCookieFile) {
      await props.onImportCookieFile(fileTarget)
      return
    }
    const fileResult = await appStoreActions.importCookiesToProfile(fileTarget)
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

  return {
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
    destinationProfile:
      openingLabel || profileId === 'default'
        ? translateBrowserSessionProfileLabel(openingLabel, profileId, t)
        : null,
    effectiveSelection,
    activeCategories,
    setSelection,
    detectedHost,
    siteScope,
    canImport,
    closeIfIdle,
    handleImportFile,
    retry: () => runCategories(retrySelection, activeRun),
    submit: () =>
      runCategories(
        effectiveSelection,
        selectedOption && {
          profileId,
          option: selectedOption,
          pageRoute,
          detectedHost,
          sshTargetId,
          cookiesOnlyRemote,
          sites: chosenSites
        }
      )
  }
}
