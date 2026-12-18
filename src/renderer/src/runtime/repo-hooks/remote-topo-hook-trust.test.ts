import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersistedTrustedTopoHooks } from '../../../../shared/workspace-setup/topo-yaml-hook-types'
import { RuntimeRpcCallError } from '../rpc/calls/runtime-rpc-result'

const callRuntimeRpcMock = vi.fn()

vi.mock('../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

import {
  mutatePairedHostTopoHookTrust,
  readPairedHostTopoHookTrust,
  subscribePairedHostTopoHookTrust
} from './remote-topo-hook-trust'

describe('paired host topo.yaml hook trust concurrency invariants', () => {
  beforeEach(() => {
    callRuntimeRpcMock.mockReset()
  })

  it('serializes concurrent legacy fallback writes so neither mutation clobbers the other', async () => {
    let serverTrust: PersistedTrustedTopoHooks = {}
    const firstGetGate = Promise.withResolvers<void>()
    let firstGetReached = false
    let getCount = 0

    callRuntimeRpcMock.mockImplementation(
      async (
        target: { kind: 'environment'; environmentId: string },
        method: string,
        params: unknown
      ) => {
        if (method === 'ui.mutateTopoHookTrust') {
          throw new RuntimeRpcCallError(
            {
              id: 'req-1',
              ok: false,
              error: { code: 'method_not_found', message: 'Unknown method' }
            },
            target
          )
        }
        if (method === 'ui.get') {
          getCount += 1
          const snapshot = { ...serverTrust }
          if (getCount === 1) {
            firstGetReached = true
            await firstGetGate.promise
          }
          return { ui: { trustedTopoHooks: snapshot } }
        }
        if (method === 'ui.set') {
          if (
            typeof params !== 'object' ||
            params === null ||
            !('trustedTopoHooks' in params) ||
            typeof params.trustedTopoHooks !== 'object' ||
            params.trustedTopoHooks === null
          ) {
            throw new Error('Missing trustedTopoHooks payload')
          }
          serverTrust = { ...params.trustedTopoHooks }
          return { ui: { trustedTopoHooks: serverTrust } }
        }
        throw new Error(`Unexpected method: ${method}`)
      }
    )

    const hostId = 'runtime:env-serialize' as const
    const writeA = mutatePairedHostTopoHookTrust(hostId, {
      action: 'alwaysTrust',
      repoId: 'repo-a'
    })
    const writeB = mutatePairedHostTopoHookTrust(hostId, {
      action: 'alwaysTrust',
      repoId: 'repo-b'
    })

    await vi.waitFor(() => {
      expect(firstGetReached).toBe(true)
    })
    firstGetGate.resolve()

    await Promise.all([writeA, writeB])
    expect(Object.keys(serverTrust).toSorted()).toEqual(['repo-a', 'repo-b'])
  })

  it('prevents an in-flight read started before a write from overwriting fresh written state', async () => {
    const staleReadGate = Promise.withResolvers<unknown>()
    let staleReadStarted = false
    const freshTrust: PersistedTrustedTopoHooks = { 'repo-x': { all: { approvedAt: 42 } } }

    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'ui.get') {
        staleReadStarted = true
        return await staleReadGate.promise
      }
      if (method === 'ui.mutateTopoHookTrust') {
        return { ui: { trustedTopoHooks: freshTrust } }
      }
      throw new Error(`Unexpected method: ${method}`)
    })

    const hostId = 'runtime:env-stale-read' as const
    const observed: PersistedTrustedTopoHooks[] = []
    const unsubscribe = subscribePairedHostTopoHookTrust(hostId, (trust) => {
      observed.push(trust)
    })

    const staleReadPromise = readPairedHostTopoHookTrust(hostId, { background: true })
    await vi.waitFor(() => {
      expect(staleReadStarted).toBe(true)
    })

    // Write finishes while the earlier ui.get is still in flight.
    await mutatePairedHostTopoHookTrust(hostId, { action: 'alwaysTrust', repoId: 'repo-x' })
    staleReadGate.resolve({ ui: { trustedTopoHooks: {} } })

    const readResult = await staleReadPromise
    unsubscribe()

    expect(readResult).toEqual(freshTrust)
    expect(observed).toEqual([freshTrust])
  })
})
