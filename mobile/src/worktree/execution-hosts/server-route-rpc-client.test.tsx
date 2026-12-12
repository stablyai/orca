// A workspace route on a relayed server reports that server's connection, not only the paired computer's.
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

it('follows the server down and back while the paired computer stays connected', async () => {
  vi.useFakeTimers()
  let relay: MobileRelayHost['relay'] = 'ready'
  let paired: ConnectionState = 'connected'
  const pairedListeners = new Set<(state: ConnectionState) => void>()
  const client: RpcClient = {
    sendRequest: async () => ({
      id: '1',
      ok: true,
      result: { hosts: [{ hostId: 'runtime:box', label: 'Box', health: 'available', relay }] },
      _meta: { runtimeId: 'desk' }
    }),
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => paired,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 1,
    getGeneration: () => 0,
    onStateChange: (listener) => {
      pairedListeners.add(listener)
      return () => pairedListeners.delete(listener)
    },
    notifyForeground: () => {},
    close: () => {}
  }
  let route: RpcClient | null | undefined
  const Route = () => {
    route = useWorkspaceServer({
      client,
      connState: 'connected',
      desktopCapabilities: [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY],
      executionHost: 'runtime:box'
    }).server?.client
    return null
  }
  let renderer: ReactTestRenderer | undefined
  await act(async () => {
    renderer = create(createElement(Route))
  })
  const poll = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(3_000)
    })
  await poll()
  if (!route) {
    throw new Error('no server client')
  }
  const heard: ConnectionState[] = []
  const stop = route.onStateChange((state) => heard.push(state))
  const generation = route.getGeneration?.() ?? 0
  const connectedAt = route.getLastConnectedAt() ?? 0

  relay = 'unavailable'
  await poll()
  expect(route.getState()).toBe('connecting')
  relay = 'ready'
  await poll()
  expect(heard).toEqual(['connecting', 'connected'])
  expect(route.getGeneration?.()).toBe(generation + 1)
  expect(route.getLastConnectedAt()).toBeGreaterThan(connectedAt)

  relay = 'unavailable'
  await poll()
  const setPaired = (next: ConnectionState) =>
    act(() => {
      paired = next
      pairedListeners.forEach((listener) => listener(next))
    })
  setPaired('reconnecting')
  expect(route.getState()).toBe('reconnecting')
  // The paired computer is back before its server list is: the server was last seen down.
  setPaired('connected')
  expect(route.getState()).toBe('connecting')
  relay = 'ready'
  await poll()
  expect(heard.slice(2)).toEqual(['connecting', 'reconnecting', 'connecting', 'connected'])

  stop()
  act(() => renderer?.unmount())
  expect(pairedListeners.size).toBe(1)
  vi.useRealTimers()
})
