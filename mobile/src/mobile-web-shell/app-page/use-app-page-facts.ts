import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { useShown, useSignInKey } from '../../account/computers/use-account-computers'
import { undismissedAppUpdate } from '../../app-update/app-update-checker'
import { isRetiredGithubAndroidApp, useAppUpdateState } from '../../app-update/app-update-runtime'
import type { HostCatalogEntry } from '../../host-catalog/host-profile'
import {
  peekSettledHostList,
  subscribeHostListLoadRevision
} from '../../host-catalog/host-list-load-sharing'
import { recomputeOn } from '../../hooks/recompute-on'
import { loadHostCatalog } from '../../host-catalog/host-store'
import { useRpcClientContext } from '../../transport/connection/client-context'
import { pairedPeerFingerprint } from '../../transport/encryption/paired-peer-fingerprint'
import { useAppSettingsFacts } from './use-app-settings-facts'
import type { BridgeAppComputer, BridgeAppFacts } from '../bridge/app-page/bridge-app-page'

/** Names, addresses and dates only: the credential, the key and the relay address stay in the app. */
function appComputer(entry: HostCatalogEntry): BridgeAppComputer {
  const { lastKnownHostPlatform, lastKnownMachineName, personalName } = entry
  return {
    id: entry.id,
    name: entry.name,
    pairedPeerFingerprint: pairedPeerFingerprint(entry.publicKeyB64),
    ...(personalName === undefined ? {} : { personalName }),
    ...(lastKnownMachineName === undefined ? {} : { lastKnownMachineName }),
    ...(lastKnownHostPlatform === undefined ? {} : { lastKnownHostPlatform }),
    endpoint: entry.endpoint,
    lastConnected: entry.lastConnected,
    credentialStatus: entry.credentialStatus,
    hasRelay: entry.relay !== undefined
  }
}

/** What an app page draws from the app, and how to read the paired list again. */
export function useAppPageFacts(
  focused: boolean,
  launchTap: { readonly x: number; readonly y: number } | null
): {
  facts: BridgeAppFacts
  rereadComputers: () => Promise<void>
} {
  const connections = useRpcClientContext()
  const [stored, setCatalog] = useState<HostCatalogEntry[] | null>(
    () => peekSettledHostList()?.catalog ?? null
  )
  // The page learns of, and so reaches, only the computers a person sees.
  const catalog = useShown(stored)
  const signInKey = useSignInKey()
  const [connectionsTick, connectionsMoved] = useReducer((count: number) => count + 1, 0)
  const [returns, returned] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    const change = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        returned()
      }
    })
    return () => change.remove()
  }, [])
  const update = undismissedAppUpdate(useAppUpdateState())
  const reread = useRef(async (): Promise<void> => {
    // A failed read proves nothing about the computers, so the ones already shown stay.
    const next = await loadHostCatalog().catch(() => null)
    if (next !== null) {
      setCatalog(next)
    }
  }).current

  useEffect(() => {
    void reread()
    return subscribeHostListLoadRevision(() => void reread())
  }, [reread, signInKey])
  useEffect(() => connections.subscribeAllHosts(connectionsMoved), [connections])

  const settings = useAppSettingsFacts()
  const version = isRetiredGithubAndroidApp ? undefined : update?.version
  const facts = useMemo(
    (): BridgeAppFacts =>
      recomputeOn([connectionsTick], () => ({
        focused,
        computers: catalog?.map(appComputer) ?? null,
        disconnected: (catalog ?? []).flatMap(({ id }) =>
          connections.getExistingClient(id) === null &&
          connections.getKnownState(id) === 'disconnected'
            ? [id]
            : []
        ),
        ...(version === undefined ? {} : { update: { version } }),
        ...(launchTap === null ? {} : { launchTap }),
        returns,
        settings
      })),
    [catalog, connections, connectionsTick, focused, launchTap, returns, settings, version]
  )
  return { facts, rereadComputers: reread }
}
