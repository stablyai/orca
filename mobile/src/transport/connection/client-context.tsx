// Share one host client across screens; see docs/mobile-shared-client-per-host.md.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode
} from 'react'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { StableLogicalRpcClient } from './stable-logical-rpc-client'
import { subscribeConnectionRevivalTriggers } from '../../diagnostics/connection/connection-revival-triggers'
import { publishConnectionRevival } from '../../diagnostics/connection/connection-revival-signal'
import { subscribeConnectionLogBackgroundFlush } from '../../diagnostics/connection/connection-log-background-flush'
import { HostClientOpenRegistry } from './host-client-open-registry'
import {
  HostClientAcquisitionRegistry,
  type HostClientAcquisition
} from './host-client-acquisition-registry'
import { HostOpenRetryScheduler } from './host-open-retry-scheduler'
import { openHostClientEntry, type HostClientStoreEntry } from './host-entry-opener'
import { shouldPreserveActiveRelay } from '../relay/relay-reconnect-preservation'
import { requestHostBundleRefresh } from '../../mobile-web-shell/update-recovery/host-bundle-refresh'
import { mobileAgentSenderStore } from '../../session/native-chat/transcript/agent-messages/mobile-agent-sender-store'
import {
  connectionLogStore,
  recordConnectionRevival
} from '../../diagnostics/connection/persisted-connection-log-store'
import {
  applyPrimedHostAutoConnect,
  bumpHostPreferenceRevision,
  createHostClientSelectors,
  listHostClients,
  notifyAllHostListeners,
  notifyHostStateListeners,
  primeHostProfiles,
  subscribeAllHostListener,
  subscribeHostStateListener,
  syncDisabledAutoConnectHost,
  type CloseEntryOptions
} from './host-client-context-state'
import {
  clearHostClientProviderState,
  closeHostClientEntry,
  holdHostClientEntry,
  releaseHostClientAcquisition,
  reviveHostClientEntries,
  type HostClientLifecycleRefs
} from './host-client-lifecycle'
import type { ConnectionState } from './connection-state'
import type { HostProfile } from '../../host-catalog/host-profile'
import type { RefreshHostClientOptions, RpcClientContextValue } from './rpc-client-context-contract'

type StoreEntry = HostClientStoreEntry

const Ctx = createContext<RpcClientContextValue | null>(null)

export function RpcClientProvider({ children }: { children: ReactNode }) {
  // Propagate through per-host listeners; storing entries in React state would rerender the whole tree.
  const storeRef = useRef<Map<string, StoreEntry>>(new Map())
  const stateListenersRef = useRef<Map<string, Set<(state: ConnectionState) => void>>>(new Map())
  const allHostsListenersRef = useRef<Set<() => void>>(new Set())

  // Pending opens keyed by hostId so two acquire() callers in the same render don't race the host lookup.
  const pendingOpensRef = useRef(new HostClientOpenRegistry())
  const pendingAcquisitionsRef = useRef<Map<string, number>>(new Map())
  const acquisitionsRef = useRef(new HostClientAcquisitionRegistry())
  const manualDemandRef = useRef<Set<string>>(new Set())
  // Disconnect holds until Connect or the computer's own screen; lists and retries never redial these.
  const userDisconnectedRef = useRef<Set<string>>(new Set())
  const retrySchedulerRef = useRef<HostOpenRetryScheduler | null>(null)

  // Cache loaded profiles to avoid a second keychain/storage pass on cold start.
  const primedHostsRef = useRef<Map<string, HostProfile>>(new Map())
  // Survives forgetPrimedHost on endpoint refresh so disabled hosts keep 'disconnected' state without flashing.
  const disabledAutoConnectHostsRef = useRef<Set<string>>(new Set())
  // Monotonic per-host revision fencing stale cold loadHosts() writes against newer preference updates.
  const preferenceRevisionByHostRef = useRef<Map<string, number>>(new Map())
  // Remember hosts that connected this session so manual Retry does not demote them to cold Tailnet dormancy.
  const previouslyConnectedHostsRef = useRef<Set<string>>(new Set())

  const hasActiveDemand = (hostId: string): boolean =>
    acquisitionsRef.current.activeCount(hostId) > 0 || manualDemandRef.current.has(hostId)
  const canDialHost = (hostId: string): boolean =>
    hasActiveDemand(hostId) ||
    (!userDisconnectedRef.current.has(hostId) &&
      !disabledAutoConnectHostsRef.current.has(hostId) &&
      primedHostsRef.current.get(hostId)?.autoConnect !== false)

  const notifyHostState = (hostId: string, state: ConnectionState) =>
    notifyHostStateListeners(stateListenersRef.current, hostId, state)
  const notifyAllHosts = () => notifyAllHostListeners(allHostsListenersRef.current)

  const lifecycleRefs = (): HostClientLifecycleRefs => ({
    store: storeRef.current,
    pendingOpens: pendingOpensRef.current,
    retryScheduler: retrySchedulerRef.current,
    acquisitions: acquisitionsRef.current,
    pendingAcquisitions: pendingAcquisitionsRef.current,
    manualDemand: manualDemandRef.current,
    primedHosts: primedHostsRef.current,
    disabledAutoConnectHosts: disabledAutoConnectHostsRef.current,
    preferenceRevisions: preferenceRevisionByHostRef.current,
    previouslyConnectedHosts: previouslyConnectedHostsRef.current,
    notifyHostState,
    notifyAllHosts
  })

  const closeEntry = useCallback(
    (hostId: string, options: CloseEntryOptions) =>
      closeHostClientEntry(lifecycleRefs(), hostId, options),
    []
  )

  const openEntry = useCallback(
    (hostId: string, allowUnowned = false): Promise<StoreEntry | null> => {
      const retryScheduler = retrySchedulerRef.current
      if (!retryScheduler) {
        throw new Error('host retry scheduler not initialized')
      }
      return openHostClientEntry(
        {
          store: storeRef.current,
          pendingOpens: pendingOpensRef.current,
          pendingAcquisitions: pendingAcquisitionsRef.current,
          primedHosts: primedHostsRef.current,
          disabledAutoConnectHosts: disabledAutoConnectHostsRef.current,
          getPreferenceRevision: (id) => preferenceRevisionByHostRef.current.get(id) ?? 0,
          previouslyConnectedHosts: previouslyConnectedHostsRef.current,
          retryScheduler,
          notifyHostState,
          notifyAllHosts,
          shouldOpenHost: (host) =>
            hasActiveDemand(hostId) ||
            (!userDisconnectedRef.current.has(hostId) && host.autoConnect !== false),
          deferConnectingNotification: !allowUnowned && !hasActiveDemand(hostId)
        },
        hostId,
        allowUnowned
      ).then((entry) => {
        if (entry) {
          manualDemandRef.current.delete(hostId)
          // Recompute held state now that one-shot manual Connect demand has cleared.
          const current = storeRef.current.get(hostId)
          if (current) {
            holdHostClientEntry(current, current.refCount, canDialHost(hostId))
          }
        }
        return entry
      })
    },
    []
  )

  if (!retrySchedulerRef.current) {
    retrySchedulerRef.current = new HostOpenRetryScheduler({
      canRetry: (hostId, generation) =>
        pendingOpensRef.current.isGenerationCurrent(hostId, generation) &&
        ((pendingAcquisitionsRef.current.get(hostId) ?? 0) > 0 ||
          manualDemandRef.current.has(hostId)) &&
        canDialHost(hostId) &&
        !storeRef.current.has(hostId) &&
        pendingOpensRef.current.getActivePromise(hostId) === null,
      open: (hostId) => void openEntry(hostId, manualDemandRef.current.has(hostId))
    })
  }

  // Return existing clients synchronously; consumers retry async opens from state-driven effects.
  const acquire = useCallback(
    (
      hostId: string,
      acquisition: HostClientAcquisition,
      host?: HostProfile,
      passive = false
    ): RpcClient | null => {
      if (host) {
        primedHostsRef.current.set(hostId, host)
        syncDisabledAutoConnectHost(disabledAutoConnectHostsRef.current, hostId, host.autoConnect)
        bumpHostPreferenceRevision(preferenceRevisionByHostRef.current, hostId)
      }
      const acquisitionCount = acquisitionsRef.current.acquire(hostId, acquisition, passive)
      const existing = storeRef.current.get(hostId)
      if (existing) {
        if (!passive) {
          userDisconnectedRef.current.delete(hostId)
        }
        const allowDial = canDialHost(hostId)
        holdHostClientEntry(existing, acquisitionCount, allowDial)
        if (!passive || allowDial) {
          existing.client.notifyDemand?.()
        }
        return existing.client
      }
      pendingAcquisitionsRef.current.set(hostId, acquisitionCount)
      if (passive && !canDialHost(hostId)) {
        return null
      }
      if (!passive) {
        userDisconnectedRef.current.delete(hostId)
      }
      void openEntry(hostId)
      return null
    },
    [openEntry]
  )

  const primeHosts = useCallback(
    (hosts: HostProfile[]) =>
      primeHostProfiles(
        primedHostsRef.current,
        hosts,
        disabledAutoConnectHostsRef.current,
        preferenceRevisionByHostRef.current
      ),
    []
  )

  const refreshHostClient = useCallback(
    (hostId: string, options?: RefreshHostClientOptions) => {
      const nextAutoConnect = applyPrimedHostAutoConnect(
        primedHostsRef.current,
        disabledAutoConnectHostsRef.current,
        preferenceRevisionByHostRef.current,
        hostId,
        options?.autoConnect
      )
      const activeDemand = hasActiveDemand(hostId)
      const allowReconnect = activeDemand || nextAutoConnect !== false
      if (allowReconnect) {
        // Re-pairing or editing a computer that auto-connects (or is actively open) clears any Disconnect hold.
        userDisconnectedRef.current.delete(hostId)
      }
      if (options?.keepActive && activeDemand) {
        return
      }
      // Keep the updated autoConnect:false profile on toggle-off so getKnownState stays 'disconnected'.
      const forgetPrimedHost = !(options?.keepActive && !allowReconnect)
      closeEntry(hostId, { forgetPrimedHost, preserveAcquisitions: true })
      if ((pendingAcquisitionsRef.current.get(hostId) ?? 0) > 0 && allowReconnect) {
        void openEntry(hostId)
      }
    },
    [closeEntry, openEntry]
  )

  const forgetHostClient = useCallback(
    (hostId: string) => {
      userDisconnectedRef.current.delete(hostId)
      disabledAutoConnectHostsRef.current.delete(hostId)
      preferenceRevisionByHostRef.current.delete(hostId)
      closeEntry(hostId, { forgetPrimedHost: true, preserveAcquisitions: false })
      mobileAgentSenderStore.forgetHost(hostId)
    },
    [closeEntry]
  )

  const disconnectHostClient = useCallback(
    (hostId: string) => {
      userDisconnectedRef.current.add(hostId)
      closeEntry(hostId, { forgetPrimedHost: false, preserveAcquisitions: false })
    },
    [closeEntry]
  )

  const releaseAcquisition = useCallback(
    (hostId: string, acquisition: HostClientAcquisition, closeWhenUnused: boolean) =>
      releaseHostClientAcquisition(
        lifecycleRefs(),
        canDialHost,
        closeEntry,
        hostId,
        acquisition,
        closeWhenUnused
      ),
    [closeEntry]
  )

  const release = useCallback(
    (hostId: string, acquisition: HostClientAcquisition) =>
      releaseAcquisition(hostId, acquisition, false),
    [releaseAcquisition]
  )
  const releaseAndCloseIfUnused = useCallback(
    (hostId: string, acquisition: HostClientAcquisition) =>
      releaseAcquisition(hostId, acquisition, true),
    [releaseAcquisition]
  )

  const closeIfUnused = useCallback(
    (hostId: string) => {
      if (
        acquisitionsRef.current.count(hostId) === 0 &&
        (storeRef.current.has(hostId) || pendingOpensRef.current.getActivePromise(hostId) !== null)
      ) {
        closeEntry(hostId, { forgetPrimedHost: false, preserveAcquisitions: false })
      }
    },
    [closeEntry]
  )

  const forceReconnect = useCallback(
    async (hostId: string) => {
      userDisconnectedRef.current.delete(hostId)
      const entry = storeRef.current.get(hostId)
      const logical = entry?.client as Partial<StableLogicalRpcClient> | undefined
      if (entry && shouldPreserveActiveRelay(entry, logical)) {
        // Keep a Relay-active host on its existing recovery state; rebuilding the
        // facade starts the unreachable direct endpoint before Relay can race it.
        entry.client.notifyForeground('app-resume')
        requestHostBundleRefresh(hostId)
        return
      }
      // Preserve owners across close/re-pair while keeping observers from becoming owners.
      const savedRefCount = acquisitionsRef.current.count(hostId)
      manualDemandRef.current.add(hostId)
      if (entry) {
        if (entry.client.getLastConnectedAt() !== null) {
          previouslyConnectedHostsRef.current.add(hostId)
        }
        entry.unsubState()
        entry.unsubConnectionPath()
        entry.client.close()
        storeRef.current.delete(hostId)
      }
      pendingOpensRef.current.cancel(hostId)
      retrySchedulerRef.current?.cancel(hostId)
      if (savedRefCount > 0) {
        pendingAcquisitionsRef.current.set(
          hostId,
          Math.max(savedRefCount, pendingAcquisitionsRef.current.get(hostId) ?? 0)
        )
      }
      // Keep Retry amber throughout reopen.
      notifyHostState(hostId, 'connecting')
      // Notify after closing the retiring client so mounted screens wait for the replacement connection.
      requestHostBundleRefresh(hostId)
      await openEntry(hostId, true)
    },
    [openEntry]
  )

  const selectors = useMemo(
    () =>
      createHostClientSelectors(
        storeRef.current,
        pendingOpensRef.current,
        userDisconnectedRef.current,
        primedHostsRef.current,
        disabledAutoConnectHostsRef.current
      ),
    []
  )

  const subscribeHostState = useCallback(
    (hostId: string, listener: (state: ConnectionState) => void) =>
      subscribeHostStateListener(stateListenersRef.current, hostId, listener),
    []
  )
  const getAllClients = useCallback(() => listHostClients(storeRef.current), [])
  const subscribeAllHosts = useCallback(
    (listener: () => void) => subscribeAllHostListener(allHostsListenersRef.current, listener),
    []
  )

  // Close all clients on provider unmount. Empty deps: [closeEntry] would let Fast Refresh tear down all live sockets.
  useEffect(() => () => clearHostClientProviderState(lifecycleRefs(), closeEntry), [])

  // Use OS revival signals to recover live sessions without restart.
  useEffect(
    () =>
      subscribeConnectionRevivalTriggers((reason) => {
        reviveHostClientEntries(
          pendingAcquisitionsRef.current,
          retrySchedulerRef.current,
          storeRef.current,
          reason,
          recordConnectionRevival,
          canDialHost
        )
        publishConnectionRevival(reason)
      }),
    []
  )

  // Flush failed log writes before background suspension can prevent another append.
  useEffect(() => subscribeConnectionLogBackgroundFlush(() => void connectionLogStore.flush()), [])

  const value = useMemo<RpcClientContextValue>(
    () => ({
      acquire,
      release,
      releaseAndCloseIfUnused,
      closeIfUnused,
      forceReconnect,
      refreshHostClient,
      forgetHostClient,
      disconnectHostClient,
      ...selectors,
      subscribeHostState,
      getAllClients,
      subscribeAllHosts,
      primeHosts
    }),
    [
      acquire,
      release,
      releaseAndCloseIfUnused,
      closeIfUnused,
      forceReconnect,
      refreshHostClient,
      forgetHostClient,
      disconnectHostClient,
      selectors,
      subscribeHostState,
      getAllClients,
      subscribeAllHosts,
      primeHosts
    ]
  )

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useRpcClientContext(): RpcClientContextValue {
  const ctx = useContext(Ctx)
  if (!ctx) {
    throw new Error('useHostClient must be used inside <RpcClientProvider>')
  }
  return ctx
}
