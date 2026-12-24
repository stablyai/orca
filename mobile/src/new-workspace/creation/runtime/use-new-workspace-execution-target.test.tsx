import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { useNewWorkspaceExecutionTarget } from './use-new-workspace-execution-target'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

const cache = new QueryClient()
let renderer: ReactTestRenderer | undefined
let target: ReturnType<typeof useNewWorkspaceExecutionTarget>

afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = undefined
  cache.clear()
})

function Probe({ client, id }: { client: FakeRpcClient; id: string }) {
  target = useNewWorkspaceExecutionTarget({
    client,
    hostId: 'desktop',
    executionHostId: `ssh:${id}`,
    connectionId: id,
    visible: true
  })
  return null
}

async function pick(client: FakeRpcClient, id: string) {
  const view = (
    <QueryClientProvider client={cache}>
      <Probe client={client} id={id} />
    </QueryClientProvider>
  )
  await act(async () => {
    if (renderer) {
      renderer.update(view)
    } else {
      renderer = create(view)
    }
  })
}

function lastRequest(client: FakeRpcClient, method: 'ssh.getState' | 'ssh.connect') {
  const request = client.requests.findLast((req) => req.method === method)
  if (!request) {
    throw new Error(`Missing ${method} request`)
  }
  return request
}

async function connect(client: FakeRpcClient) {
  await act(async () => {
    void target.connect()
  })
  return lastRequest(client, 'ssh.connect')
}

function state(targetId: string, status: string) {
  return rpcSuccess(targetId, { state: { targetId, status, error: null, reconnectAttempt: 0 } })
}

it.each(['success', 'failure'])(
  'keeps the new SSH target connected after a late %s',
  async (outcome) => {
    const client = createFakeRpcClient()
    await pick(client, 'first')
    await act(async () =>
      lastRequest(client, 'ssh.getState').resolve(state('first', 'disconnected'))
    )
    const pending = await connect(client)
    await pick(client, 'second')
    await act(async () => lastRequest(client, 'ssh.getState').resolve(state('second', 'connected')))
    expect(target.sshGate.requiresConnection).toBe(false)
    await act(async () => {
      if (outcome === 'success') {
        pending.resolve(state('first', 'connected'))
      } else {
        pending.reject(new Error('Connection failed'))
      }
    })
    expect(target.sshGate).toMatchObject({ status: 'connected', requiresConnection: false })
  }
)

it('keeps an earlier state read from undoing a successful Connect', async () => {
  const client = createFakeRpcClient()
  await pick(client, 'first')
  const initialRead = lastRequest(client, 'ssh.getState')
  const pending = await connect(client)
  await act(async () => pending.resolve(state('first', 'connected')))
  await act(async () => initialRead.resolve(state('first', 'disconnected')))
  expect(target.sshGate.requiresConnection).toBe(false)
})

it('keeps an authentication failure from the replacement client for the same SSH target', async () => {
  const old = createFakeRpcClient()
  await pick(old, 'first')
  const pending = await connect(old)
  const next = createFakeRpcClient()
  await pick(next, 'first')
  await act(async () => lastRequest(next, 'ssh.getState').resolve(state('first', 'auth-failed')))
  await act(async () => pending.resolve(state('first', 'connected')))
  expect(target.sshGate).toMatchObject({ status: 'auth-failed', requiresConnection: true })
})

it('follows the original connection when returning to it while another is starting', async () => {
  const client = createFakeRpcClient()
  await pick(client, 'first')
  const first = await connect(client)
  await pick(client, 'second')
  const second = await connect(client)
  await pick(client, 'first')
  expect(target.sshGate.connectInProgress).toBe(true)
  await act(async () => first.resolve(state('first', 'connected')))
  await act(async () => second.reject(new Error('Connection failed')))
  expect(target.sshGate.requiresConnection).toBe(false)
})
