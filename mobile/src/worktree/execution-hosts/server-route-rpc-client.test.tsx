// A workspace route on a relayed server reports that server's connection without driving feed polling on its own.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

vi.mock('react-native', () => ({ AppState: { currentState: 'active' } }))
vi.mock('../../transport/connection/host-status-gates', () => ({ useHostStatusGates: () => ({}) }))

const { useWorkspaceServer } = await import('./workspace-server')

it('follows the server down and back, stays passive after unmount, and keeps down state across paired reconnect', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(10_000)

  let relay: MobileRelayHost['relay'] = 'ready'
  let paired: ConnectionState = 'connected'
  let reconnectAttempt = 0
  let pairedConnectedAt = 5_000
  let hostListReads = 0
  const pairedListeners = new Set<(state: ConnectionState) => void>()

  const client: RpcClient = {
    sendRequest: async (method) => {
      if (method === 'mobileRelay.hosts.list') {
        hostListReads += 1
        return {
          id: '1',
          ok: true,
          result: { hosts: [{ hostId: 'runtime:box', label: 'Box', health: 'available', relay }] },
          _meta: { runtimeId: 'desk' }
        }
      }
      return { id: '2', ok: true, result: { installationIds: [] }, _meta: { runtimeId: 'desk' } }
    },
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => paired,
    getReconnectAttempt: () => reconnectAttempt,
    getLastConnectedAt: () => pairedConnectedAt,
    getGeneration: () => 0,
    onStateChange: (listener) => {
      pairedListeners.add(listener)
      return () => pairedListeners.delete(listener)
    },
    notifyForeground: () => {},
    close: () => {}
  }

  const observed: { server: ReturnType<typeof useWorkspaceServer>['server'] } = { server: null }
  const Route = ({ connState }: { connState: ConnectionState }) => {
    observed.server = useWorkspaceServer({
      client,
      connState,
      desktopCapabilities: [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY],
      executionHost: 'runtime:box'
    }).server
    return null
  }

  let renderer: ReactTestRenderer | undefined
  let stop: (() => void) | undefined
  try {
    await act(async () => {
      renderer = create(createElement(Route, { connState: paired }))
    })
    const poll = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(3_000)
      })
    await poll()
    const route = observed.server?.client
    if (!route) {
      throw new Error('no server client')
    }

    const heard: ConnectionState[] = []
    const listenersBefore = pairedListeners.size
    stop = route.onStateChange((state) => heard.push(state))
    expect(pairedListeners.size).toBe(listenersBefore + 1)

    const initialGeneration = route.getGeneration?.() ?? 0
    const initialConnectedAt = route.getLastConnectedAt() ?? 0
    expect(initialConnectedAt).toBe(5_000)

    // 1. Server drops and returns while the paired computer stays connected.
    relay = 'unavailable'
    await poll()
    expect(route.getState()).toBe('connecting')
    expect(observed.server?.state).toBe('connecting')
    relay = 'ready'
    await poll()
    expect(heard).toEqual(['connecting', 'connected'])
    expect(observed.server?.state).toBe('connected')
    expect(route.getGeneration?.()).toBe(initialGeneration + 1)
    expect(route.getLastConnectedAt()).toBeGreaterThanOrEqual(16_000)

    const setPaired = (next: ConnectionState, attempt = 0) =>
      act(() => {
        paired = next
        reconnectAttempt = attempt
        if (next === 'connected') {
          pairedConnectedAt = Date.now()
        }
        renderer?.update(createElement(Route, { connState: next }))
        pairedListeners.forEach((listener) => listener(next))
      })

    // 2. Paired computer drops and returns while server remains ready: no extra server return counted.
    const genBeforePairedBlip = route.getGeneration?.() ?? 0
    setPaired('reconnecting', 1)
    setPaired('reconnecting', 2)
    expect(heard.slice(2)).toEqual(['reconnecting', 'reconnecting'])
    setPaired('connected', 0)
    await poll()
    expect(route.getGeneration?.()).toBe(genBeforePairedBlip)
    expect(heard.slice(2)).toEqual(['reconnecting', 'reconnecting', 'connected'])

    // 3. Server drops, then paired computer drops and returns before the next list: server stays down and keeps its name.
    relay = 'unavailable'
    await poll()
    setPaired('reconnecting', 1)
    expect(route.getState()).toBe('reconnecting')
    expect(observed.server?.state).toBe('reconnecting')
    setPaired('connected', 0)
    expect(route.getState()).toBe('connecting')
    expect(observed.server?.state).toBe('connecting')
    expect(observed.server?.name).toBe('Box')
    relay = 'ready'
    await poll()
    expect(route.getState()).toBe('connected')
    expect(observed.server?.state).toBe('connected')
    expect(route.getGeneration?.()).toBe(genBeforePairedBlip + 1)

    // 4. Unmounting the route stops feed polling even if a passive client.onStateChange listener remains attached.
    act(() => renderer?.unmount())
    renderer = undefined
    const readsAfterUnmount = hostListReads
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(hostListReads).toBe(readsAfterUnmount)

    stop?.()
    stop = undefined
    expect(pairedListeners.size).toBe(listenersBefore)
  } finally {
    stop?.()
    if (renderer) {
      act(() => renderer?.unmount())
    }
    vi.useRealTimers()
  }
})
