import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createStableLogicalRpcClient } from './stable-logical-rpc-client'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { readRuntimeStatusProbe, startRuntimeStatusProbe } from './runtime-status-probe'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it('records the status its cutover retry read from the replacement connection', async () => {
  const lan = createFakeRpcClient({ getLastConnectedAt: () => 100 })
  // Real sessions reject their pending requests on close.
  lan.close = () => lan.requests.forEach(({ reject }) => reject(new Error('Client closed')))
  const relay = createFakeRpcClient({ getLastConnectedAt: () => 200 })
  const client = createStableLogicalRpcClient(lan, 'lan')
  const published: unknown[] = []
  const stop = startRuntimeStatusProbe(client, (status) => published.push(status?.capabilities))

  await client.migrateTo(relay, 'relay')
  await vi.advanceTimersByTimeAsync(25)
  relay.requests[0]!.resolve(rpcSuccess('new', { capabilities: ['new-capability'] }))
  await vi.advanceTimersByTimeAsync(0)

  expect(published).toEqual([['new-capability']])
  expect(readRuntimeStatusProbe(client)?.capabilities).toEqual(['new-capability'])
  stop()
})
