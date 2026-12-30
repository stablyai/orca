import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type {
  BrowserImportFolderPreview,
  BrowserImportPreview
} from '#shared/browser/import/browser-data-import-types'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import {
  buildBrowserImportGroups,
  type BrowserImportSourceOption,
  type DetectedImportBrowser
} from '@/lib/browser/cookies/browser-data-import-model'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { getBrowserSettingsHostId } from '@/store/slices/browser/hosts/browser-host-state'
import { pageCookieImportHostId } from '@/store/slices/browser/profiles/browser-page-cookie-import-route'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import type { BrowserDataImportDialogProps } from './BrowserDataImportDialog'

const EMPTY_BROWSERS: readonly DetectedImportBrowser[] = []

function useImportPolicy() {
  const passwordsBlocked = useOrcaTeamFeatureBlocked(
    ORCA_CLOUD_TEAM_POLICY_FLAGS.browserPasswordImport
  )
  const cookiesBlocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.browserCookieImport)
  const extensionsBlocked = useOrcaTeamFeatureBlocked(
    ORCA_CLOUD_TEAM_POLICY_FLAGS.browserExtensions
  )
  const extensionsEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.browserExtensionsEnabled !== false
  )

  return {
    passwords: !passwordsBlocked,
    cookies: !cookiesBlocked,
    extensions: !extensionsBlocked && extensionsEnabled
  }
}

function useInstalledSources(
  {
    detectedBrowsers: propBrowsers,
    detectedBrowsersLoaded: propLoaded,
    destinationRoute,
    onFetchDetectedBrowsers
  }: BrowserDataImportDialogProps,
  cookiesOnlyRemote: boolean
) {
  const mountedRef = useMountedRef()
  const settingsHostId = useAppStoreFieldsWhen(
    !propBrowsers,
    ['browserSessionHostIdOverride', 'settings'],
    getBrowserSettingsHostId,
    null
  )
  // When a host disappears, Settings renders the fallback before updating its store.
  const targetHostId =
    destinationRoute?.kind === 'remote-runtime'
      ? toRuntimeExecutionHostId(destinationRoute.environmentId)
      : pageCookieImportHostId(destinationRoute)
  const ready = !settingsHostId || !targetHostId || settingsHostId === targetHostId
  const storeBrowsers = useAppStoreKey('detectedBrowsers', (detectedBrowsers) =>
    propBrowsers || !ready ? null : detectedBrowsers
  )
  const storeLoaded = useAppStoreKey('detectedBrowsersLoaded', (detectedBrowsersLoaded) =>
    propBrowsers ? true : detectedBrowsersLoaded
  )
  const sourceMachine = useAppStoreKey('detectedBrowsersHost', (host) =>
    propBrowsers ? undefined : host?.machine
  )
  const detectedBrowsers = propBrowsers ?? storeBrowsers ?? EMPTY_BROWSERS
  const detectedBrowsersLoaded = ready && (propLoaded ?? storeLoaded)

  const groups = useMemo(
    () => buildBrowserImportGroups(detectedBrowsers, sourceMachine, cookiesOnlyRemote),
    [detectedBrowsers, sourceMachine, cookiesOnlyRemote]
  )
  const fetchCallbackRef = useRef(onFetchDetectedBrowsers)
  const [searchFailed, setSearchFailed] = useState(false)

  const searchForBrowsers = useCallback(async (): Promise<void> => {
    if (fetchCallbackRef.current) {
      fetchCallbackRef.current()
      return
    }
    setSearchFailed(false)
    await appStoreActions.fetchDetectedBrowsers()
    // Settling without a result means the search itself never ran.
    const state = useAppStore.getState()
    if (
      mountedRef.current &&
      settingsHostId === getBrowserSettingsHostId(state) &&
      !state.detectedBrowsersLoaded
    ) {
      setSearchFailed(true)
    }
  }, [mountedRef, settingsHostId])

  useEffect(() => {
    if (ready) {
      void searchForBrowsers()
    }
  }, [ready, searchForBrowsers])

  return {
    groups,
    detectedBrowsers,
    sourceMachine,
    detectedBrowsersLoaded,
    searchFailed,
    searchForBrowsers
  }
}

function importRoute({ pageRoute, destinationRoute }: BrowserDataImportDialogProps) {
  return pageRoute && pageRoute.kind !== 'local' ? pageRoute : destinationRoute
}

// Different hosts commonly share the same profile id. Changing a display label is harmless.
export function browserImportTargetKey(props: BrowserDataImportDialogProps): string {
  const route = importRoute(props)
  if (!route || route.kind === 'local') {
    return JSON.stringify([props.profileId, 'local'])
  }
  const host = route.kind === 'ssh' ? route.sshTargetId : route.environmentId
  const page = route.kind === 'client-host' ? route.browserPageId : null
  return JSON.stringify([props.profileId, route.kind, host, page])
}

export function useBrowserImportSources(props: BrowserDataImportDialogProps) {
  const route = importRoute(props)
  const cookiesOnlyRemote = route?.kind === 'client-host' || route?.kind === 'remote-runtime'
  const sshTargetId = route?.kind === 'ssh' ? route.sshTargetId : undefined
  const remoteHostLabel = route && route.kind !== 'local' ? route.hostLabel : null

  const installed = useInstalledSources(props, cookiesOnlyRemote)
  const policy = useImportPolicy()
  const [localApi] = useState(() => window.api.browser.sessionImportSources)
  const previewApi = !installed.sourceMachine && !cookiesOnlyRemote ? localApi : undefined
  const api = !route || route.kind === 'local' ? previewApi : undefined
  return {
    ...installed,
    api,
    previewApi,
    policy: { ...policy, history: true },
    route,
    cookiesOnlyRemote,
    blockedByPolicy: cookiesOnlyRemote && !policy.cookies,
    sshTargetId,
    remoteHostLabel
  }
}

export type BrowserImportSources = ReturnType<typeof useBrowserImportSources>

// Drop abandoned selections before they queue more work on the desktop’s shared worker.
const installedPreviews = new PrioritySemaphore(1)
const PREVIEW_SLOT_TIMEOUT_MS = 60_000

async function previewInstalledBrowser(
  signal: AbortSignal,
  read: () => Promise<BrowserImportPreview>
) {
  const release = await installedPreviews.acquire(0, signal)
  // Bound the wait for the next selection without discarding a late result for the current one.
  const deadline = setTimeout(release, PREVIEW_SLOT_TIMEOUT_MS)
  try {
    signal.throwIfAborted()
    return await read()
  } finally {
    clearTimeout(deadline)
    release()
  }
}

export function useBrowserImportPreview(
  source: BrowserImportSourceOption,
  api: BrowserImportSources['api'],
  showExtensions: boolean
) {
  const [preview, setPreview] = useState<
    (BrowserImportPreview & Pick<BrowserImportFolderPreview, 'issue' | 'pendingHistory'>) | null
  >(null)
  const [version, setVersion] = useState(0)
  const lifetime = useRef<AbortSignal | null>(null)
  const namesRequested = useRef(false)
  const { browserFamily, profileDirectory } = source
  const folder = browserFamily === 'folder'
  const enabled = api && browserFamily !== 'file' && !source.machine
  useEffect(() => {
    if (!enabled || !api) {
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    lifetime.current = signal
    namesRequested.current = false
    const request = folder
      ? api.previewFolder(profileDirectory, 'allow-pending').then((result) => {
          if (signal.aborted || !result.pendingHistory) {
            return result
          }
          setPreview(result)
          return api.previewFolder(profileDirectory)
        })
      : previewInstalledBrowser(signal, () => api.previewBrowser(browserFamily, profileDirectory))
    void request
      .then((result) => {
        if (!signal.aborted) {
          setPreview(result)
        }
      })
      .catch(() => {
        if (!signal.aborted) {
          setPreview(folder ? { issue: 'unreadable' } : {})
        }
      })
    return () => controller.abort()
  }, [api, enabled, browserFamily, profileDirectory, folder, version])
  const loadingNames = showExtensions && preview?.needsExtensionNames
  useEffect(() => {
    const signal = lifetime.current
    if (!api || !loadingNames || !preview || !signal || signal.aborted || namesRequested.current) {
      return
    }
    namesRequested.current = true
    // A profile may have changed. Only update labels for IDs originally offered.
    void previewInstalledBrowser(signal, () =>
      api.previewBrowser(browserFamily, profileDirectory, 'extensionNames')
    )
      .catch((): BrowserImportPreview => ({}))
      .then(({ extensions }) => {
        if (signal.aborted) {
          return
        }
        const names = new Map(extensions?.map(({ id, name }) => [id, name]))
        setPreview({
          ...preview,
          needsExtensionNames: false,
          extensions: preview.extensions?.map(({ id, name }) => {
            const label = names.get(id) ?? name
            return { id, name: /^__MSG_.+__$/.test(label) ? id : label }
          })
        })
      })
  }, [api, browserFamily, profileDirectory, loadingNames, preview])
  return {
    preview: preview ?? {},
    pending: Boolean((enabled && !preview) || preview?.pendingHistory || loadingNames),
    retry: () => {
      setPreview(null)
      setVersion((v) => v + 1)
    }
  }
}
