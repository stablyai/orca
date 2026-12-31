import { useLatestThreadPutAside } from '../../agents/threads/put-aside-reach'
import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { canRemove } from '../../account/computers/account-computers'
import { phoneComputers } from '../../account/computers/phone-computers'
import {
  shownNow,
  usePhoneComputersState,
  useShown,
  useSignInKey
} from '../../account/computers/use-account-computers'
import { undismissedAppUpdate } from '../../app-update/app-update-checker'
import { isRetiredGithubAndroidApp, useAppUpdateState } from '../../app-update/app-update-runtime'
import type { HostCatalogEntry } from '../../host-catalog/host-profile'
import {
  peekSettledHostList,
  subscribeHostListLoadRevision
} from '../../host-catalog/host-list-load-sharing'
import { recomputeOn } from '../../hooks/recompute-on'
import { loadHostCatalogWithAuthority } from '../../host-catalog/host-store'
import {
  MAX_SENT_ON_PAGE,
  useSentWorkspaces,
  type SentWorkspace
} from '../../new-workspace/sent/sent-workspaces'
import { useRpcClientContext } from '../../transport/connection/client-context'
import { pairedPeerFingerprint } from '../../transport/encryption/paired-peer-fingerprint'
import { useAppSettingsFacts } from './use-app-settings-facts'
import type { BridgeAppComputer, BridgeAppFacts } from '../bridge/app-page/bridge-app-page'
import { BRIDGE_MAX_HOST_FIELD_CHARS } from '../bridge/protocol/bridge-caps'

/** Names, addresses and dates only: the credential, the key and the relay address stay in the app. */
function appComputer(entry: HostCatalogEntry, removable: boolean): BridgeAppComputer {
  const { lastKnownHostPlatform, lastKnownMachineName, personalName } = entry
  return {
    id: entry.id,
    name: entry.name.slice(0, BRIDGE_MAX_HOST_FIELD_CHARS),
    pairedPeerFingerprint: pairedPeerFingerprint(entry.publicKeyB64),
    ...(personalName === undefined
      ? {}
      : { personalName: personalName.slice(0, BRIDGE_MAX_HOST_FIELD_CHARS) }),
    ...(lastKnownMachineName === undefined ? {} : { lastKnownMachineName }),
    ...(lastKnownHostPlatform === undefined ? {} : { lastKnownHostPlatform }),
    endpoint: entry.endpoint,
    lastConnected: entry.lastConnected,
    credentialStatus: entry.credentialStatus,
    hasRelay: entry.relay !== undefined,
    openedByAccount: entry.openedBy !== undefined,
    removable
  }
}

const canRemoveNow = (entry: HostCatalogEntry) => canRemove(entry, phoneComputers.getState())

const clip = (text: string) => text.slice(0, BRIDGE_MAX_HOST_FIELD_CHARS)
const clipped = (text: string | undefined) => (text === undefined ? undefined : clip(text))

/** A text over the page's limit would drop the whole entry. */
function appSentWorkspace(sent: SentWorkspace): SentWorkspace {
  const { state, task, news: _news, ...rest } = sent
  return {
    ...rest,
    project: clip(sent.project),
    computer: clipped(sent.computer),
    task: clipped(task?.trim().split('\n')[0]),
    state:
      state.kind === 'failed'
        ? { ...state, message: clip(state.message) }
        : state.kind === 'ready'
          ? {
              ...state,
              name: clip(state.name),
              warning: clipped(state.warning)
            }
          : state
  }
}

/** What an app page draws from the app, and how to read the paired list again. */
export function useAppPageFacts(
  focused: boolean,
  launchTap: { readonly x: number; readonly y: number } | null
): {
  facts: BridgeAppFacts
  rereadComputers: () => Promise<BridgeAppComputer[] | null>
} {
  const connections = useRpcClientContext()
  const [stored, setCatalog] = useState<HostCatalogEntry[] | null>(
    () => peekSettledHostList()?.catalog ?? null
  )
  const [catalogAuthoritative, setCatalogAuthoritative] = useState(
    () => peekSettledHostList()?.catalogAuthoritative ?? false
  )
  // The page learns of, and so reaches, only the computers a person sees.
  const catalog = useShown(stored)
  const signInKey = useSignInKey()
  const account = usePhoneComputersState()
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
  const latestRead = useRef<Promise<BridgeAppComputer[] | null> | null>(null)
  const reread = useRef((): Promise<BridgeAppComputer[] | null> => {
    // A failed read proves nothing about the computers, so the ones already shown stay.
    const read: Promise<BridgeAppComputer[] | null> = loadHostCatalogWithAuthority()
      .catch(() => null)
      .then((next) => {
        // One that waited on the keystore may come back after a computer it still names was removed.
        if (latestRead.current !== read) {
          return latestRead.current
        }
        if (next !== null) {
          setCatalog(next.catalog)
          setCatalogAuthoritative(next.authoritative)
        } else {
          setCatalogAuthoritative(false)
        }
        return (
          next && shownNow(next.catalog).map((entry) => appComputer(entry, canRemoveNow(entry)))
        )
      })
    latestRead.current = read
    return read
  }).current

  useEffect(() => {
    void reread()
    return subscribeHostListLoadRevision(() => void reread())
  }, [reread, signInKey])
  useEffect(() => connections.subscribeAllHosts(connectionsMoved), [connections])

  const settings = useAppSettingsFacts()
  const sent = useSentWorkspaces()
  const putAside = useLatestThreadPutAside()
  const version = isRetiredGithubAndroidApp ? undefined : update?.version
  const facts = useMemo(
    (): BridgeAppFacts =>
      recomputeOn([connectionsTick], () => ({
        focused,
        computers: catalog?.map((entry) => appComputer(entry, canRemove(entry, account))) ?? null,
        computersAuthoritative: catalogAuthoritative,
        computersPairedHostIds: stored?.map(({ id }) => id) ?? null,
        disconnected: (catalog ?? []).flatMap(({ id }) =>
          connections.getExistingClient(id) === null &&
          connections.getKnownState(id) === 'disconnected'
            ? [id]
            : []
        ),
        ...(version === undefined ? {} : { update: { version } }),
        ...(launchTap === null ? {} : { launchTap }),
        returns,
        settings,
        sentWorkspaces: sent.slice(-MAX_SENT_ON_PAGE).map(appSentWorkspace),
        ...(putAside === null ? {} : { putAside })
      })),
    [
      account,
      catalog,
      catalogAuthoritative,
      connections,
      connectionsTick,
      focused,
      launchTap,
      putAside,
      returns,
      sent,
      settings,
      stored,
      version
    ]
  )
  return { facts, rereadComputers: reread }
}
