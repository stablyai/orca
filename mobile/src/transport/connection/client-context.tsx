// Share one host client across screens.
import { useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { AppState } from 'react-native'
import {
  hasTailscale,
  readTailscale,
  setTailscaleForeground,
  subscribeTailscale
} from '../../tailscale/tailscale'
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
  createHostClientSelectors,
  notifyAllHostListeners,
  notifyHostStateListeners,
  primeHostProfiles,
  subscribeAllHostListener,
  subscribeHostStateListener,
  type CloseEntryOptions
} from './host-client-context-state'
import type { ConnectionState } from './connection-state'
import type { HostProfile } from '../../host-catalog/host-profile'
import {
  isHostUserDisconnected,
  setHostUserDisconnected
} from '../../host-catalog/host-user-disconnect'
import {
  RpcClientContext,
  useOptionalRpcClientContext,
  type RpcClientContextValue
} from './rpc-client-context-contract'

type StoreEntry = HostClientStoreEntry

function holdEntry(entry: StoreEntry, acquisitionCount: number): void {
  entry.refCount = acquisitionCount
  entry.client.setHeld?.(acquisitionCount > 0)
}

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
  const retrySchedulerRef = useRef<HostOpenRetryScheduler | null>(null)

  // Cache loaded profiles to avoid a second keychain/storage pass on cold start.
  const primedHostsRef = useRef<Map<string, HostProfile>>(new Map())
  // Remember hosts that connected this session so manual Retry does not demote them to cold Tailnet dormancy.
  const previouslyConnectedHostsRef = useRef<Set<string>>(new Set())

  const notifyHostState = (hostId: string, state: ConnectionState) =>
    notifyHostStateListeners(stateListenersRef.current, hostId, state)
  const notifyAllHosts = () => notifyAllHostListeners(allHostsListenersRef.current)

  const closeEntry = useCallback((hostId: string, options: CloseEntryOptions) => {
    const entry = storeRef.current.get(hostId)
    const acquisitionCount = acquisitionsRef.current.count(hostId)
    pendingOpensRef.current.cancel(hostId)
    retrySchedulerRef.current?.cancel(hostId)
    if (options.preserveAcquisitions && acquisitionCount > 0) {
      pendingAcquisitionsRef.current.set(hostId, acquisitionCount)
    } else {
      acquisitionsRef.current.clear(hostId)
      pendingAcquisitionsRef.current.delete(hostId)
    }
    if (!options.preserveAcquisitions) {
      manualDemandRef.current.delete(hostId)
    }
    if (options.forgetPrimedHost) {
      primedHostsRef.current.delete(hostId)
      if (!options.preserveAcquisitions) {
        previouslyConnectedHostsRef.current.delete(hostId)
      }
    }
    entry?.unsubState()
    entry?.unsubConnectionPath()
    storeRef.current.delete(hostId)
    entry?.client.close()
    notifyHostState(hostId, 'disconnected')
    notifyAllHosts()
  }, [])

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
          previouslyConnectedHosts: previouslyConnectedHostsRef.current,
          retryScheduler,
          notifyHostState,
          notifyAllHosts
        },
        hostId,
        allowUnowned
      ).then((entry) => {
        if (entry) {
          manualDemandRef.current.delete(hostId)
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
        !isHostUserDisconnected(hostId) &&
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
      }
      const acquisitionCount = acquisitionsRef.current.acquire(hostId, acquisition)
      const existing = storeRef.current.get(hostId)
      if (existing) {
        holdEntry(existing, acquisitionCount)
        existing.client.notifyDemand?.()
        return existing.client
      }
      pendingAcquisitionsRef.current.set(hostId, acquisitionCount)
      if (passive && isHostUserDisconnected(hostId)) {
        return null
      }
      setHostUserDisconnected(hostId, false)
      void openEntry(hostId)
      return null
    },
    [openEntry]
  )

  const primeHosts = useCallback(
    (hosts: HostProfile[]) => primeHostProfiles(primedHostsRef.current, hosts),
    []
  )

  const refreshHostClient = useCallback(
    (hostId: string) => {
      // Re-pairing or editing the computer is a Connect.
      setHostUserDisconnected(hostId, false)
      closeEntry(hostId, { forgetPrimedHost: true, preserveAcquisitions: true })
      if ((pendingAcquisitionsRef.current.get(hostId) ?? 0) > 0) {
        void openEntry(hostId)
      }
    },
    [closeEntry, openEntry]
  )

  const forgetHostClient = useCallback(
    (hostId: string) => {
      setHostUserDisconnected(hostId, false)
      closeEntry(hostId, { forgetPrimedHost: true, preserveAcquisitions: false })
      mobileAgentSenderStore.forgetHost(hostId)
    },
    [closeEntry]
  )

  const disconnectHostClient = useCallback(
    (hostId: string) => {
      setHostUserDisconnected(hostId, true)
      manualDemandRef.current.delete(hostId)
      closeEntry(hostId, { forgetPrimedHost: false, preserveAcquisitions: true })
    },
    [closeEntry]
  )

  // Keep foreground sockets alive at zero references so transient navigation gaps do not flash disconnected.
  const release = useCallback((hostId: string, acquisition: HostClientAcquisition) => {
    const acquisitionCount = acquisitionsRef.current.release(hostId, acquisition)
    if (acquisitionCount === null) {
      return
    }
    const entry = storeRef.current.get(hostId)
    if (entry) {
      holdEntry(entry, acquisitionCount)
      return
    }
    if (acquisitionCount > 0) {
      pendingAcquisitionsRef.current.set(hostId, acquisitionCount)
    } else {
      pendingAcquisitionsRef.current.delete(hostId)
      if (!manualDemandRef.current.has(hostId)) {
        pendingOpensRef.current.cancel(hostId)
        retrySchedulerRef.current?.cancel(hostId)
      }
    }
  }, [])

  const releaseAndCloseIfUnused = useCallback(
    (hostId: string, acquisition: HostClientAcquisition) => {
      const acquisitionCount = acquisitionsRef.current.release(hostId, acquisition)
      if (acquisitionCount === null) {
        if (acquisitionsRef.current.count(hostId) === 0) {
          closeEntry(hostId, { forgetPrimedHost: false, preserveAcquisitions: false })
        }
        return
      }
      const entry = storeRef.current.get(hostId)
      if (entry) {
        holdEntry(entry, acquisitionCount)
        if (entry.refCount === 0) {
          closeEntry(hostId, { forgetPrimedHost: false, preserveAcquisitions: false })
        }
        return
      }
      if (acquisitionCount > 0) {
        pendingAcquisitionsRef.current.set(hostId, acquisitionCount)
      } else {
        closeEntry(hostId, { forgetPrimedHost: false, preserveAcquisitions: false })
      }
    },
    [closeEntry]
  )

  const closeIfUnused = useCallback(
    (hostId: string) => {
      const entry = storeRef.current.get(hostId)
      const acquisitionCount = acquisitionsRef.current.count(hostId)
      const hasPendingOpen = pendingOpensRef.current.getActivePromise(hostId) !== null
      if (!entry && acquisitionCount === 0 && !hasPendingOpen) {
        return
      }
      if (acquisitionCount === 0) {
        closeEntry(hostId, { forgetPrimedHost: false, preserveAcquisitions: false })
      }
    },
    [closeEntry]
  )

  const forceReconnect = useCallback(
    async (hostId: string) => {
      setHostUserDisconnected(hostId, false)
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
    () => createHostClientSelectors(storeRef.current, pendingOpensRef.current),
    []
  )

  const subscribeHostState = useCallback(
    (hostId: string, listener: (state: ConnectionState) => void) =>
      subscribeHostStateListener(stateListenersRef.current, hostId, listener),
    []
  )

  const getAllClients = useCallback(
    () =>
      Array.from(storeRef.current, ([hostId, entry]) => ({
        hostId,
        client: entry.client,
        pairedPeerFingerprint: entry.pairedPeerFingerprint
      })),
    []
  )

  const subscribeAllHosts = useCallback(
    (listener: () => void) => subscribeAllHostListener(allHostsListenersRef.current, listener),
    []
  )

  // Close all clients on provider unmount. Empty deps: [closeEntry] would let Fast Refresh tear down all live sockets.
  useEffect(() => {
    const store = storeRef.current
    return () => {
      pendingOpensRef.current.cancelAll()
      retrySchedulerRef.current?.cancelAll()
      acquisitionsRef.current.clearAll()
      manualDemandRef.current.clear()
      pendingAcquisitionsRef.current.clear()
      for (const [hostId] of store) {
        closeEntry(hostId, { forgetPrimedHost: true, preserveAcquisitions: false })
      }
    }
  }, [])

  useEffect(() => {
    if (!hasTailscale()) {
      return
    }
    let connected = false
    const unsubscribe = subscribeTailscale(() => {
      const next = readTailscale().state === 'connected'
      if (next === connected) {
        return
      }
      connected = next
      for (const { client } of storeRef.current.values()) {
        const path = client.getActivePath?.()
        if (path === 'tailscale' && next && client.getState() !== 'connected') {
          client.notifyForeground('focus')
        } else if (path === 'tailscale' || path === 'relay') {
          client.notifyForeground('network-change')
        }
      }
    })
    setTailscaleForeground(AppState.currentState !== 'background')
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        setTailscaleForeground(false)
      } else if (state === 'active') {
        setTailscaleForeground(true)
      }
    })
    return () => {
      sub.remove()
      unsubscribe()
      setTailscaleForeground(false)
    }
  }, [])

  // Use OS revival signals to recover live sessions without restart.
  useEffect(() => {
    return subscribeConnectionRevivalTriggers((reason) => {
      if (reason === 'network-change' && AppState.currentState === 'active') {
        setTailscaleForeground(true)
      }
      for (const hostId of pendingAcquisitionsRef.current.keys()) {
        retrySchedulerRef.current?.expedite(hostId)
      }
      for (const [hostId, entry] of storeRef.current) {
        recordConnectionRevival(hostId, reason)
        try {
          entry.client.notifyForeground(reason)
        } catch {
          // One broken physical session must not block recovery for other hosts.
        }
      }
      publishConnectionRevival(reason)
    })
  }, [])

  // Flush failed log writes before background suspension can prevent another append.
  useEffect(() => {
    return subscribeConnectionLogBackgroundFlush(() => {
      void connectionLogStore.flush()
    })
  }, [])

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
      hasPendingAcquisition: (hostId) => pendingAcquisitionsRef.current.has(hostId),
      getKnownState: (hostId) =>
        isHostUserDisconnected(hostId) ? 'disconnected' : selectors.getKnownState(hostId),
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

  return <RpcClientContext.Provider value={value}>{children}</RpcClientContext.Provider>
}

export { useOptionalRpcClientContext }

export function useRpcClientContext(): RpcClientContextValue {
  const ctx = useContext(RpcClientContext)
  if (!ctx) {
    throw new Error('useHostClient must be used inside <RpcClientProvider>')
  }
  return ctx
}
