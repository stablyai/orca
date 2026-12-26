import { expect, it } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { scopeRpcClientToExecutionHost } from './execution-host-scoped-rpc-client'
import { peerBoundRpcClient } from './peer-bound-rpc-client'

it('retains the verified peer on routed requests and subscriptions despite caller overrides', async () => {
  const desktop = createFakeRpcClient()
  const client = peerBoundRpcClient(
    scopeRpcClientToExecutionHost(desktop, 'runtime:seed'),
    'seed-original-peer'
  )
  const routed = client.requestRoute?.({ worktreeId: 'folder:/seed' }).client
  expect(routed).toBe(client)
  expect(
    peerBoundRpcClient(scopeRpcClientToExecutionHost(desktop, 'runtime:seed'), 'seed-original-peer')
  ).toBe(client)
  const options = {
    timeoutMs: 100,
    envelope: { executionHost: 'runtime:replacement', expectedPeerFingerprint: 'replacement-peer' }
  }
  const request = routed!.sendRequest('session.tabs.list', { worktreeId: 'folder:/seed' }, options)
  expect(desktop.requests[0].args).toEqual([
    'session.tabs.list',
    { worktreeId: 'folder:/seed' },
    {
      timeoutMs: 100,
      envelope: { executionHost: 'runtime:seed', expectedPeerFingerprint: 'seed-original-peer' }
    }
  ])
  desktop.requests[0].resolve({ id: 'seed', ok: true, result: { tabs: [] } })
  await request
  const stop = routed!.subscribe('events', {}, () => {}, options)
  expect(desktop.streams[0].envelope).toEqual({
    executionHost: 'runtime:seed',
    expectedPeerFingerprint: 'seed-original-peer'
  })
  stop()
  expect(desktop.streams[0].unsubscribes).toBe(1)
})
