import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import {
  buildBrowserImportGroups,
  type DetectedImportBrowser
} from '@/lib/browser/cookies/browser-data-import-model'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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
    onFetchDetectedBrowsers
  }: BrowserDataImportDialogProps,
  cookiesOnlyRemote: boolean
) {
  const mountedRef = useMountedRef()
  const storeBrowsers = useAppStoreKey('detectedBrowsers', (detectedBrowsers) =>
    propBrowsers ? null : detectedBrowsers
  )
  const storeLoaded = useAppStoreKey('detectedBrowsersLoaded', (detectedBrowsersLoaded) =>
    propBrowsers ? true : detectedBrowsersLoaded
  )
  const sourceMachine = useAppStoreKey('detectedBrowsersHost', (host) =>
    propBrowsers ? undefined : host?.machine
  )
  const detectedBrowsers = propBrowsers ?? storeBrowsers ?? EMPTY_BROWSERS
  const detectedBrowsersLoaded = propLoaded ?? storeLoaded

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
    if (mountedRef.current && !useAppStore.getState().detectedBrowsersLoaded) {
      setSearchFailed(true)
    }
  }, [mountedRef])

  useEffect(() => {
    void searchForBrowsers()
  }, [searchForBrowsers])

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
