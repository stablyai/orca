// PR #62316 (STA-25558) copied a growing settled-server Set in React state on every server reply,
// triggering extra re-renders even on refused/failed reads and for callers like Tasks that discard settlement.
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import {
  createFakeRpcClient,
  flushBridge,
  type FakeRpcClient
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { useServerRepos } from './use-server-repos'

const SERVER_COUNT = 20

const failedReply = (id: string): RpcResponse => ({
  id,
  ok: false,
  error: { code: 'internal_error', message: 'server unavailable' }
})

function makeServers(count: number): {
  clients: Map<ExecutionHostId, RpcClient>
  fakes: { hostId: ExecutionHostId; client: FakeRpcClient }[]
} {
  const clients = new Map<ExecutionHostId, RpcClient>()
  const fakes: { hostId: ExecutionHostId; client: FakeRpcClient }[] = []
  for (let i = 0; i < count; i += 1) {
    const hostId: ExecutionHostId = `runtime:server-${i}`
    const client = createFakeRpcClient()
    clients.set(hostId, client)
    fakes.push({ hostId, client })
  }
  return { clients, fakes }
}

describe('useServerRepos perf contract', () => {
  let renderer: ReactTestRenderer | undefined

  afterEach(async () => {
    await act(async () => renderer?.unmount())
    renderer = undefined
  })

  it('causes zero extra renders on refused or failed server replies', async () => {
    const { clients, fakes } = makeServers(SERVER_COUNT)
    let renders = 0
    let latestMapSize = -1

    function Harness() {
      renders += 1
      const reposByHost = useServerRepos(clients, true, 0)
      latestMapSize = reposByHost.size
      return null
    }

    await act(async () => {
      renderer = create(<Harness />)
    })
    expect(renders).toBe(1)

    for (const { hostId, client } of fakes) {
      const req = client.requests.find((entry) => entry.method === 'repo.list')
      expect(req).toBeDefined()
      await act(async () => {
        req!.resolve(failedReply(hostId))
        await flushBridge()
      })
    }

    expect(latestMapSize).toBe(0)
    expect(renders).toBe(1)
  })
})
