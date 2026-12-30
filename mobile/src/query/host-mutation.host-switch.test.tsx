// A write whose reply was lost on host A must be settled with host A, never with the host the screen switched to.
import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { HostMutationHandle } from './host-mutation'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))

const { markRpcDeliveryUnknown } = await import('../transport/rpc/rpc-delivery-ambiguity')
const { defineHostMutation, runHostMutation, useHostMutation } = await import('./host-mutation')
const { readViewBase } = await import('./host-read-client')
const { terminalRename } = await import('../session/tabs/mobile-session-rename-mutations')

// Which host each send and confirm reached.
const reached: string[] = []
const hostNames = new Map<object, string>()
function fakeClient(name: string, initial: ConnectionState) {
  let state = initial
  const client = createFakeRpcClient({ getState: () => state, getLastConnectedAt: () => 1 })
  hostNames.set(client, name)
  return {
    client,
    setState: (next: ConnectionState) => {
      state = next
      client.pushState(next)
    }
  }
}

// The write is sent through the fail-fast read view of the host's client.
const hostOf = (client: RpcClient) => hostNames.get(readViewBase(client))

// Like workspaceRename: the reply to the send is lost; the confirm re-checks it.
const rename = defineHostMutation({
  offline: 'draft',
  send: async (client: RpcClient) => {
    reached.push(`send ${hostOf(client)}`)
    await heldSend
    throw markRpcDeliveryUnknown(new Error('Connection interrupted'))
  },
  confirm: async (client: RpcClient) => {
    reached.push(`confirm ${hostOf(client)}`)
    await heldConfirm
    return 'ok'
  }
})

// Lets the write's pending promise steps run.
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

// A test can hold the send's or the confirm's reply, to settle it later.
let heldSend: Promise<void> | null = null
let heldConfirm: Promise<void> | null = null

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  reached.length = 0
  heldSend = null
  heldConfirm = null
})

// Host A's rename goes out and its connection drops before the reply.
async function renameLostOnHostA() {
  const queryClient = new QueryClient()
  const a = fakeClient('A', 'connected')
  const b = fakeClient('B', 'connected')
  let mutate!: HostMutationHandle<object, unknown>['mutate']
  function Harness({ hostId, client }: { hostId: string; client: RpcClient }) {
    mutate = useHostMutation(rename, { hostId, client }).mutate
    return null
  }
  const render = (hostId: string, client: RpcClient) =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(Harness, { hostId, client })
    )
  act(() => {
    renderer = create(render('host-a', a.client))
  })
  const outcome: { value?: unknown } = {}
  await act(async () => {
    a.setState('reconnecting')
    void mutate({}).then(
      (value) => (outcome.value = value),
      (error: unknown) => (outcome.value = error)
    )
    await flush()
  })
  expect(reached).toEqual(['send A'])
  const show = (hostId: string, client: RpcClient) =>
    act(async () => {
      renderer!.update(render(hostId, client))
      await flush()
    })
  return { a, b, outcome, show }
}

it("does not settle host A's lost write on host B after a host switch", async () => {
  const run = await renameLostOnHostA()
  // The embedded host list switches to host B, which is connected.
  await run.show('host-b', run.b.client)

  expect(reached).toEqual(['send A'])
  expect(run.outcome.value).toBeUndefined()
})

it('rejects the write when its confirm fails after the screen closed', async () => {
  let failConfirm!: (error: Error) => void
  heldConfirm = new Promise((_resolve, reject) => (failConfirm = reject))
  const run = await renameLostOnHostA()
  await act(async () => {
    run.a.setState('connected')
    await flush()
  })
  expect(reached).toEqual(['send A', 'confirm A'])
  await run.show('host-b', run.b.client)
  act(() => renderer?.unmount())
  renderer = null

  // The confirm's reply is lost too, e.g. a request timeout, after the screen is gone.
  await act(async () => {
    failConfirm(markRpcDeliveryUnknown(new Error('Request timed out')))
    await flush()
  })

  expect(run.outcome.value).toEqual(new Error('Screen closed'))
})

it('preserves a newer terminal name when the mobile rename reply is lost', async () => {
  let title = 'Original name'
  let reconnected = false
  const client: RpcClient = {
    ...createFakeRpcClient(),
    sendRequest: async (method, params) => {
      if (
        method === 'terminal.rename' &&
        params &&
        typeof params === 'object' &&
        'title' in params &&
        typeof params.title === 'string'
      ) {
        title = params.title
        if (!reconnected) {
          throw markRpcDeliveryUnknown(new Error('Reply lost'))
        }
        return { id: 'rename', ok: true, result: {} }
      }
      if (method === 'session.tabs.list') {
        return {
          id: 'list',
          ok: true,
          result: { tabs: [{ type: 'terminal', terminal: 'terminal-1', customTitle: title }] }
        }
      }
      throw new Error(`Unexpected RPC: ${method}`)
    }
  }
  const vars = { terminal: 'terminal-1', title: 'Phone name', worktreeId: 'workspace-1' }
  const result = await runHostMutation(
    terminalRename,
    {
      hostId: 'desktop',
      queryClient: new QueryClient(),
      client: () => client,
      connected: async () => {
        title = 'New desktop name'
        reconnected = true
      }
    },
    vars
  ).catch((error: unknown) => error)

  expect(title).toBe('New desktop name')
  expect(result).toBeInstanceOf(Error)
})
