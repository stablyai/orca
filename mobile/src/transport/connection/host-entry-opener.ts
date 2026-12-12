import { attachPushRegistration } from '../../notifications/push-registration'
import { recordHostDescriptorFromStatus } from '../../host-descriptors/host-descriptor-recorder'
import { startRuntimeStatusProbe } from './runtime-status-probe'
import {
  connectionLogStore,
  recordConnectionClientSessionStart
} from '../../diagnostics/connection/persisted-connection-log-store'
import { loadHosts } from '../../host-catalog/host-store'
import { openHostLogicalClient } from './host-logical-client'
import type { HostClientOpenRegistry } from './host-client-open-registry'
import type { HostOpenRetryScheduler } from './host-open-retry-scheduler'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { StableLogicalRpcClient } from './stable-logical-rpc-client'
import type { ConnectionState } from './connection-state'
import type { HostProfile } from '../../host-catalog/host-profile'
import { clientIdForStoredToken } from '../../host-credentials/mobile-device-key'
import { syncDisabledAutoConnectHost } from './host-client-context-state'

export type HostClientStoreEntry = {
  client: RpcClient
  clientId: string
  state: ConnectionState
  refCount: number
  unsubState: () => void
  unsubConnectionPath: () => void
}

type HostEntryOpenerState = {
  store: Map<string, HostClientStoreEntry>
  pendingOpens: HostClientOpenRegistry
  pendingAcquisitions: Map<string, number>
  primedHosts: Map<string, HostProfile>
  disabledAutoConnectHosts?: Set<string>
  getPreferenceRevision?: (hostId: string) => number
  previouslyConnectedHosts: Set<string>
  retryScheduler: HostOpenRetryScheduler
  notifyHostState: (hostId: string, state: ConnectionState) => void
  notifyAllHosts: () => void
  shouldOpenHost?: (host: HostProfile) => boolean
  deferConnectingNotification?: boolean
}

type HostOpenFailureCategory = 'catalog-unavailable' | 'host-not-found' | 'client-construction'

// The host names a key-authenticated socket by its device id, whatever token string is stored.
function hostClientIdOf(client: RpcClient, deviceToken: string): string {
  return client.getAuthenticatedDeviceKeyId?.() ?? clientIdForStoredToken(deviceToken)
}

export async function openHostClientEntry(
  state: HostEntryOpenerState,
  hostId: string,
  allowUnowned = false
): Promise<HostClientStoreEntry | null> {
  const existing = state.pendingOpens.getActivePromise(hostId)
  if (existing) {
    await existing
    return state.store.get(hostId) ?? null
  }
  let resolve: () => void = () => {}
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  const ticket = state.pendingOpens.register(hostId, promise)
  let settled = false
  const settle = () => {
    if (settled) {
      return
    }
    settled = true
    state.pendingOpens.deleteIfCurrent(hostId, ticket)
    resolve()
  }
  const isCurrent = () => state.pendingOpens.isCurrent(hostId, ticket)
  const isWanted = () => allowUnowned || (state.pendingAcquisitions.get(hostId) ?? 0) > 0
  const failCurrentOpen = (category: HostOpenFailureCategory) => {
    if (!isCurrent()) {
      return
    }
    settle()
    state.notifyHostState(hostId, 'disconnected')
    state.notifyAllHosts()
    const retry = state.retryScheduler.recordFailure(hostId, ticket.generation)
    connectionLogStore.append(hostId, {
      id: `host-open-${ticket.generation}-${Date.now()}`,
      ts: Date.now(),
      level: 'error',
      code: 'host-open-failed',
      message: 'Host client open failed',
      detail: `${category}; retry ${retry.nextDelayMs}ms (failure ${retry.failureCount})`
    })
  }
  let host = state.primedHosts.get(hostId)
  if (host && state.shouldOpenHost && !state.shouldOpenHost(host)) {
    settle()
    state.retryScheduler.cancel(hostId)
    state.notifyHostState(hostId, 'disconnected')
    state.notifyAllHosts()
    return null
  }
  const notifiedConnecting = Boolean(host || !state.deferConnectingNotification)
  if (notifiedConnecting) {
    state.notifyHostState(hostId, 'connecting')
  }

  const openedPrefRevision = state.getPreferenceRevision?.(hostId) ?? 0
  try {
    if (!host) {
      try {
        const hosts = await loadHosts()
        host = hosts.find((candidate) => candidate.id === hostId)
      } catch {
        failCurrentOpen('catalog-unavailable')
        return null
      }
      if (!host) {
        failCurrentOpen('host-not-found')
        return null
      }
      if (!isCurrent()) {
        return null
      }
      const prefUpdated =
        state.getPreferenceRevision !== undefined &&
        state.getPreferenceRevision(hostId) !== openedPrefRevision
      if (prefUpdated) {
        // Preserve newer autoConnect preference updates that landed while loadHosts() was in flight.
        const latestAutoConnect = state.disabledAutoConnectHosts?.has(hostId)
          ? false
          : (state.primedHosts.get(hostId)?.autoConnect ?? true)
        host = { ...host, autoConnect: latestAutoConnect }
        state.primedHosts.set(hostId, host)
      } else {
        state.primedHosts.set(hostId, host)
        if (state.disabledAutoConnectHosts) {
          syncDisabledAutoConnectHost(state.disabledAutoConnectHosts, hostId, host.autoConnect)
        }
      }
      if (state.shouldOpenHost && !state.shouldOpenHost(host)) {
        settle()
        state.retryScheduler.cancel(hostId)
        state.notifyHostState(hostId, 'disconnected')
        state.notifyAllHosts()
        return null
      }
      if (!notifiedConnecting && isCurrent() && isWanted()) {
        state.notifyHostState(hostId, 'connecting')
      }
    }
    if (!isCurrent() || !isWanted()) {
      return null
    }
    const published = state.store.get(hostId)
    if (published) {
      settle()
      state.retryScheduler.recordSuccess(hostId)
      return published
    }

    let client: RpcClient
    try {
      recordConnectionClientSessionStart(hostId)
      client = openHostLogicalClient(host, (entry) => connectionLogStore.append(hostId, entry), {
        previouslyConnected: state.previouslyConnectedHosts.has(hostId)
      })
    } catch {
      failCurrentOpen('client-construction')
      return null
    }
    if (!isCurrent() || !isWanted() || state.store.has(hostId)) {
      client.close()
      return state.store.get(hostId) ?? null
    }
    const { deviceToken } = host
    let detachPushRegistration: (() => void) | null = null
    const syncPushRegistration = (next: ConnectionState): void => {
      if (next === 'connected') {
        detachPushRegistration ??= attachPushRegistration(hostId, client)
      } else {
        detachPushRegistration?.()
        detachPushRegistration = null
      }
    }
    // Probe descriptors per connection, with cutover retry, so every host surface shares the same read without screen-owned requests.
    let stopDescriptorProbe: (() => void) | null = null
    const syncDescriptorProbe = (next: ConnectionState): void => {
      if (next === 'connected') {
        stopDescriptorProbe ??= startRuntimeStatusProbe(client, (status) => {
          if (status) {
            recordHostDescriptorFromStatus(hostId, status)
          }
        })
      } else {
        stopDescriptorProbe?.()
        stopDescriptorProbe = null
      }
    }
    const unsubscribeState = client.onStateChange((next) => {
      const current = state.store.get(hostId)
      if (!current) {
        return
      }
      if (next === 'connected') {
        state.previouslyConnectedHosts.add(hostId)
        current.clientId = hostClientIdOf(client, deviceToken)
      }
      syncPushRegistration(next)
      syncDescriptorProbe(next)
      current.state = next
      state.notifyHostState(hostId, next)
    })
    const logical = client as Partial<StableLogicalRpcClient>
    const unsubConnectionPath =
      logical.onConnectionPathChange?.(() => {
        const current = state.store.get(hostId)
        if (current) {
          state.notifyHostState(hostId, current.state)
        }
      }) ?? (() => {})
    const entry: HostClientStoreEntry = {
      client,
      clientId: hostClientIdOf(client, deviceToken),
      state: client.getState(),
      refCount: state.pendingAcquisitions.get(hostId) ?? 0,
      unsubState: () => {
        unsubscribeState()
        detachPushRegistration?.()
        detachPushRegistration = null
        stopDescriptorProbe?.()
        stopDescriptorProbe = null
      },
      unsubConnectionPath
    }
    // A Retry press with no holder dials once; timed retries need a screen holding the host.
    client.setHeld?.(entry.refCount > 0)
    state.pendingAcquisitions.delete(hostId)
    state.store.set(hostId, entry)
    if (entry.state === 'connected') {
      state.previouslyConnectedHosts.add(hostId)
    }
    syncPushRegistration(entry.state)
    syncDescriptorProbe(entry.state)
    settle()
    const priorFailureCount = state.retryScheduler.recordSuccess(hostId)
    if (priorFailureCount > 0) {
      connectionLogStore.append(hostId, {
        id: `host-open-recovered-${ticket.generation}-${Date.now()}`,
        ts: Date.now(),
        level: 'success',
        message: 'Host client recovered',
        detail: `after ${priorFailureCount} failed open${priorFailureCount === 1 ? '' : 's'}`
      })
    }
    state.notifyHostState(hostId, entry.state)
    state.notifyAllHosts()
    return entry
  } finally {
    settle()
  }
}
