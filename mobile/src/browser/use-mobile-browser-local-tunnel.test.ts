import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  useMobileBrowserLocalTunnel,
  type MobileBrowserLocalTunnel
} from './use-mobile-browser-local-tunnel'

vi.mock('../../modules/orca-proxied-browser/src', () => ({
  OrcaProxiedBrowser: {
    isSupported: () => true,
    startProxy: () => Promise.resolve(),
    stopProxy: () => Promise.resolve()
  }
}))
vi.mock('./mobile-browser-local-proxy', () => ({
  bridgeProxiedBrowserToTunnel: () => ({ stop: () => {} }),
  proxiedBrowserStoreId: (hostId: string) => hostId
}))
vi.mock('./mobile-browser-tunnel-client', () => ({
  MobileBrowserTunnelClient: class {
    constructor({ subscribe }: { subscribe: (onEvent: () => void) => void }) {
      subscribe(() => {})
    }
    close() {}
  }
}))

it("never offers one workspace's tunnel to another, nor lets a late answer replace the new one", async () => {
  const answers: ((result: unknown) => void)[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only the tunnel channel and subscribe.
  const client = {
    browserTunnel: {},
    subscribe: (_method: string, _params: unknown, onResult: (result: unknown) => void) => {
      answers.push(onResult)
      return () => {}
    }
  } as unknown as RpcClient
  const ready = { type: 'ready', tunnelGeneration: 1, subscriptionId: 'subscription' }
  const seen: [string, MobileBrowserLocalTunnel['status']][] = []
  function Tab({ workspaceId }: { workspaceId: string }) {
    const { status } = useMobileBrowserLocalTunnel(client, 'host', workspaceId, true)
    seen.push([workspaceId, status])
    return null
  }
  let root: ReturnType<typeof create> | undefined
  act(() => void (root = create(createElement(Tab, { workspaceId: 'a' }))))
  await act(async () => answers[0]?.(ready))
  expect(seen.at(-1)).toEqual(['a', 'ready'])

  act(() => root?.update(createElement(Tab, { workspaceId: 'b' })))
  expect(seen).not.toContainEqual(['b', 'ready'])
  await act(async () => answers[1]?.(ready))
  act(() => answers[0]?.({ type: 'error', message: 'too late' }))
  expect(seen.at(-1)).toEqual(['b', 'ready'])
})
