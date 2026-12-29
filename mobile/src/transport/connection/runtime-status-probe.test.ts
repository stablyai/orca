import { expect, it, vi } from 'vitest'
import { createStableLogicalRpcClient } from './stable-logical-rpc-client'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { readRuntimeStatusProbe, startRuntimeStatusProbe } from './runtime-status-probe'

const oldReplies = [
  ['success', rpcSuccess('old', { capabilities: ['old-capability'] })],
  [
    'refusal',
    {
      id: 'old',
      ok: false,
      error: { code: 'forbidden', message: 'not allowed' }
    } as const
  ]
] as const

it.each(oldReplies)('refreshes status after a stale %s across cutover', async (_, reply) => {
  const oldSession = createFakeRpcClient({ getLastConnectedAt: () => 100 })
  const newSession = createFakeRpcClient({ getLastConnectedAt: () => 200 })
  const client = createStableLogicalRpcClient(oldSession, 'lan')
  const outcomes: unknown[] = []
  const onAttemptFailed = vi.fn()
  const stop = startRuntimeStatusProbe(
    client,
    (status) => outcomes.push(status?.capabilities),
    onAttemptFailed
  )
  try {
    await vi.waitFor(() => expect(oldSession.requests).toHaveLength(1))
    await client.migrateTo(newSession, 'relay')
    oldSession.requests[0]!.resolve(reply)
    // The prior physical reply is correlated, but must not update the newer connection's gates.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(outcomes).toEqual([])
    expect(onAttemptFailed).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(newSession.requests).toHaveLength(1))
    if (!reply.ok) {
      newSession.requests[0]!.resolve({
        id: 'current-refusal',
        ok: false,
        error: { code: 'forbidden', message: 'not allowed' }
      })
      await vi.waitFor(() => expect(onAttemptFailed).toHaveBeenCalledOnce())
      expect(outcomes).toEqual([])
      await vi.waitFor(() => expect(newSession.requests).toHaveLength(2))
    }
    newSession.requests[reply.ok ? 0 : 1]!.resolve(
      rpcSuccess('new', { capabilities: ['new-capability'] })
    )
    await vi.waitFor(() => expect(outcomes).toEqual([['new-capability']]))
    expect(readRuntimeStatusProbe(client)?.capabilities).toEqual(['new-capability'])
  } finally {
    stop()
    client.close()
  }
})
