// A paired machine's relayHostsChanged must pass the stream's own parsing to reach the relist: the
// stream drops any event type it doesn't admit, and Settings › Bots then kept a stopped WSL host
// stopped until reload, though it ran.
import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store'
import { relistOnRelayHostsChanged } from '@/hooks/ipc-events/runtime-events/relayed-wsl-host-client-events'
import { subscribeRuntimeClientEvents } from './runtime-client-events'

const streams = vi.hoisted(
  (): { onResponse: (response: RuntimeRpcResponse<unknown>) => void }[] => []
)
vi.mock('../environment-revisions/runtime-environment-pairing-refresh', () => ({
  subscribeRuntimeEnvironment: async (
    _args: unknown,
    callbacks: { onResponse: (response: RuntimeRpcResponse<unknown>) => void }
  ) => {
    streams.push(callbacks)
    return { unsubscribe: () => {} }
  }
}))

afterEach(() => {
  streams.length = 0
  vi.unstubAllGlobals()
})

it('hands a paired machine’s relayHostsChanged to the relist', async () => {
  vi.stubGlobal('window', new EventTarget())
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relist reads only id, source and deployment.
  const machine = { id: 'win-desktop', name: 'Desk PC' } as AppState['runtimeEnvironments'][number]
  useAppStore.setState({ runtimeEnvironments: [machine] })
  const relist = vi.fn()
  await subscribeRuntimeClientEvents('win-desktop', (event) =>
    relistOnRelayHostsChanged('win-desktop', event, relist)
  )
  streams[0]!.onResponse({
    id: 'runtime.clientEvents.subscribe',
    ok: true,
    result: { type: 'relayHostsChanged' },
    _meta: { runtimeId: 'desk-runtime' }
  })
  expect(relist).toHaveBeenCalledTimes(1)
})
