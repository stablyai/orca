import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { useHostStatusGates, type HostStatusGates } from './host-status-gates'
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

vi.mock('../../host-descriptors/host-app-version-store', () => ({}))
vi.mock('../../host-descriptors/host-descriptor-recorder', () => ({}))

it('trusts only a new complete shell seed after a drop and keeps older seeds pending', async () => {
  let generation = 1
  let seed: unknown = { capabilities: ['old'] }
  let complete = true
  const client = createFakeRpcClient({ getLastConnectedAt: () => generation })
  client.getShellHostStatus = () => seed
  client.isShellHostStatusComplete = () => complete
  let gates!: HostStatusGates
  function Gate({ connected }: { connected: boolean }) {
    gates = useHostStatusGates({
      hostId: undefined,
      client,
      connState: connected ? 'connected' : 'reconnecting'
    })
    return null
  }
  let root!: ReactTestRenderer
  const show = (connected: boolean) =>
    act(() => {
      const view = createElement(Gate, { connected })
      if (root) {
        root.update(view)
      } else {
        root = create(view)
      }
    })
  await show(true)
  await show(false)
  generation++
  seed = { capabilities: ['replacement'], minCompatibleMobileVersion: 999999 }
  await show(true)
  expect(gates.statusRefreshed).toBe(true)
  expect(gates.compatVerdict.kind).toBe('blocked')
  expect(readRuntimeStatusProbe(client)?.capabilities).toEqual(['replacement'])
  expect(client.requests).toEqual([])

  for (const next of [seed, null, { capabilities: ['partial'] }]) {
    await show(false)
    generation++
    complete = next === seed
    seed = next
    await show(true)
    expect(gates.statusPending).toBe(true)
    expect(gates.statusRefreshed).toBeUndefined()
    const request = client.requests.shift()
    expect(request?.method).toBe('status.get')
    await act(async () => request?.resolve(rpcSuccess('live', { capabilities: ['live'] })))
    expect(gates.hostCapabilities).toEqual(['live'])
  }
  await act(() => root.unmount())
})
