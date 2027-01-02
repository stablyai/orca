import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type {
  BrowserImportFolderPreview,
  BrowserImportPreview,
  BrowserImportSourcesApi
} from '#shared/browser/import/browser-data-import-types'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import {
  buildBrowserImportGroups,
  type BrowserImportSourceOption,
  type DetectedImportBrowser
} from '@/lib/browser/cookies/browser-data-import-model'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { browserPickerSources } from '#shared/browser/import/firefox-profile-labels'
import { BROWSER_SOURCE_COOKIE_READ_RUNTIME_CAPABILITY } from '#shared/browser/runtime/browser-runtime-capabilities'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import type { BrowserDataImportDialogProps } from './BrowserDataImportDialog'

// Settings switches to a fallback host before the store has cleared the old browser list.
export const BrowserImportHostReady = createContext(true)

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
    onFetchDetectedBrowsers
  }: BrowserDataImportDialogProps,
  cookiesOnlyRemote: boolean
) {
  const mountedRef = useMountedRef()
  const hostReady = useContext(BrowserImportHostReady)
  const ready = propBrowsers !== undefined || hostReady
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
    setSearchFailed(false)
    let loaded: boolean
    if (fetchCallbackRef.current) {
      loaded = await fetchCallbackRef.current()
    } else {
      await appStoreActions.fetchDetectedBrowsers()
      loaded = useAppStore.getState().detectedBrowsersLoaded
    }
    // Settling without a result means the search failed or never ran.
    if (mountedRef.current && !loaded) {
      setSearchFailed(true)
    }
  }, [mountedRef])

  useEffect(() => {
    if (ready) {
      void searchForBrowsers()
    }
  }, [ready, searchForBrowsers])

  return {
    groups,
    sourceMachine,
    detectedBrowsersLoaded,
    searchFailed: ready && searchFailed,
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

/** The browsers installed on a paired server that can hand their cookies to this desktop. */
function useServerSources(environmentId: string | null) {
  const canRead = useRuntimeHostStatusSelector(
    environmentId,
    (entry) =>
      entry?.status?.capabilities?.includes(BROWSER_SOURCE_COOKIE_READ_RUNTIME_CAPABILITY) === true
  )
  const target = canRead ? environmentId : null
  const [found, setFound] = useState<{
    environmentId: string
    browsers: readonly DetectedImportBrowser[]
  } | null>(null)

  useEffect(() => {
    if (!target) {
      return
    }
    let current = true
    void callRuntimeRpc(
      { kind: 'environment', environmentId: target },
      'browser.profileDetectBrowsers',
      undefined,
      { timeoutMs: 15_000 }
    )
      .then(({ browsers }) => browserPickerSources(browsers))
      .catch(() => null)
      .then((browsers) => {
        if (current) {
          setFound((earlier) =>
            browsers === null && earlier?.environmentId === target
              ? earlier
              : { environmentId: target, browsers: browsers ?? EMPTY_BROWSERS }
          )
        }
      })
    return () => {
      current = false
    }
  }, [target])

  // Kept while the server is away, so its rows don't vanish from an open dialog.
  const settled = found !== null && found.environmentId === environmentId
  const browsers = settled ? found.browsers : EMPTY_BROWSERS
  const groups = useMemo(() => buildBrowserImportGroups(browsers, 'remote', true), [browsers])
  return { groups, searching: target !== null && !settled }
}

/** The browsers an import can read: this desktop's, then in `server` the paired server's own. */
export function useBrowserImportSources(props: BrowserDataImportDialogProps) {
  const route = importRoute(props)
  const cookiesOnlyRemote = route?.kind === 'client-host' || route?.kind === 'remote-runtime'
  const environmentId = cookiesOnlyRemote ? route.environmentId : null
  const sshTargetId = route?.kind === 'ssh' ? route.sshTargetId : undefined
  const remoteHostLabel = route && route.kind !== 'local' ? route.hostLabel : null

  const installed = useInstalledSources(props, cookiesOnlyRemote)
  // Settings already lists the server's own browsers unless this desktop hosts its pages.
  const server = useServerSources(
    route?.kind === 'client-host' ||
      (installed.detectedBrowsersLoaded && installed.sourceMachine === 'client')
      ? environmentId
      : null
  )
  const policy = useImportPolicy()
  const [localApi] = useState(() => window.api.browser.sessionImportSources)
  const previewApi = !installed.sourceMachine && !cookiesOnlyRemote ? localApi : undefined
  const api = !route || route.kind === 'local' ? previewApi : undefined
  return {
    ...installed,
    detectedBrowsersLoaded: installed.detectedBrowsersLoaded && !server.searching,
    server,
    api,
    previewApi,
    policy: { ...policy, history: true },
    route,
    cookiesOnlyRemote,
    blockedByPolicy: cookiesOnlyRemote && !policy.cookies,
    environmentId,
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
  api: BrowserImportSourcesApi,
  family: string,
  directory: string,
  mode?: 'extensionNames'
) {
  const requestId = `preview:${createNonSecureContextUuid()}`
  const cancel = () => void api.release(requestId).catch(() => {})
  const release = await installedPreviews.acquire(0, signal)
  // Bound the wait for the next selection without discarding a late result for the current one.
  const deadline = setTimeout(release, PREVIEW_SLOT_TIMEOUT_MS)
  try {
    signal.throwIfAborted()
    signal.addEventListener('abort', cancel, { once: true })
    return await api.previewBrowser(family, directory, mode, requestId)
  } finally {
    signal.removeEventListener('abort', cancel)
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
  const { browserFamily, profileDirectory } = source
  const folder = browserFamily === 'folder'
  const enabled = api && browserFamily !== 'file' && !source.machine
  useEffect(() => {
    if (!enabled || !api) {
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    const request = folder
      ? api.previewFolder(profileDirectory, 'allow-pending').then((result) => {
          if (signal.aborted || !result.pendingHistory) {
            return result
          }
          setPreview(result)
          return api.previewFolder(profileDirectory)
        })
      : previewInstalledBrowser(signal, api, browserFamily, profileDirectory)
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
    if (!api || !loadingNames || !preview) {
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    // A profile may have changed. Only update labels for IDs originally offered.
    void previewInstalledBrowser(signal, api, browserFamily, profileDirectory, 'extensionNames')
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
    return () => controller.abort()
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
