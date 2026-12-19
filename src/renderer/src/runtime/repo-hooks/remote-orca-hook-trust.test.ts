import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersistedTrustedOrcaHooks } from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import { RuntimeRpcCallError } from '../rpc/calls/runtime-rpc-result'

const callRuntimeRpcMock = vi.fn()

vi.mock('../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

import {
  mutatePairedHostOrcaHookTrust,
  readPairedHostOrcaHookTrust,
  revokePairedHostOrcaHookTrust,
  subscribePairedHostOrcaHookTrust
} from './remote-orca-hook-trust'

describe('paired host orca.yaml hook trust concurrency invariants', () => {
  beforeEach(() => {
    callRuntimeRpcMock.mockReset()
  })

  it.each(['setup-only', 'recognized', 'unknown', 'stale'])(
    'does not restore concurrent revocations with a %s server approval snapshot',
    async (snapshot) => {
      const hostId = `runtime:revocation-${snapshot}` as const
      const full = { all: { approvedAt: 1 } }
      const partial = { setup: { contentHash: 'setup', approvedAt: 2 } }
      const current = snapshot === 'setup-only' ? partial : full
      let server: PersistedTrustedOrcaHooks = { target: current, other: full }
      let legacy = true
      let stale: PersistedTrustedOrcaHooks | undefined
      callRuntimeRpcMock.mockImplementation(async (_, method, params) => {
        if (method === 'ui.get') {
          return { ui: { trustedOrcaHooks: stale ?? { ...server } } }
        }
        if (method === 'ui.mutateOrcaHookTrust') {
          // An independent client revokes while this client still sees the old map.
          stale = { ...server }
          delete server.other
          if (legacy) {
            throw new RuntimeRpcCallError(
              {
                id: 'legacy',
                ok: false,
                error: { code: 'method_not_found', message: 'Unknown method' }
              },
              { kind: 'environment', environmentId: 'legacy' }
            )
          }
          delete server[params.repoId]
        } else if (method === 'ui.set') {
          server = params.trustedOrcaHooks
        } else {
          throw new Error('Unexpected method')
        }
        return { ui: { trustedOrcaHooks: { ...server } } }
      })
      if (snapshot !== 'unknown') {
        await readPairedHostOrcaHookTrust(hostId)
      }
      if (snapshot === 'stale') {
        server.target = partial
      }
      await expect(revokePairedHostOrcaHookTrust(hostId, 'target')).rejects.toThrow()
      expect(server).toEqual({ target: snapshot === 'stale' ? partial : current })
      legacy = false
      server.other = full
      await revokePairedHostOrcaHookTrust(hostId, 'target')
      expect(server).toEqual({})
    }
  )

  it('serializes concurrent legacy fallback writes so neither mutation clobbers the other', async () => {
    let serverTrust: PersistedTrustedOrcaHooks = {}
    const firstGetGate = Promise.withResolvers<void>()
    let firstGetReached = false
    let getCount = 0

    callRuntimeRpcMock.mockImplementation(
      async (
        target: { kind: 'environment'; environmentId: string },
        method: string,
        params: unknown
      ) => {
        if (method === 'ui.mutateOrcaHookTrust') {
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
          return { ui: { trustedOrcaHooks: snapshot } }
        }
        if (method === 'ui.set') {
          if (
            typeof params !== 'object' ||
            params === null ||
            !('trustedOrcaHooks' in params) ||
            typeof params.trustedOrcaHooks !== 'object' ||
            params.trustedOrcaHooks === null
          ) {
            throw new Error('Missing trustedOrcaHooks payload')
          }
          serverTrust = { ...params.trustedOrcaHooks }
          return { ui: { trustedOrcaHooks: serverTrust } }
        }
        throw new Error(`Unexpected method: ${method}`)
      }
    )

    const hostId = 'runtime:env-serialize' as const
    const writeA = mutatePairedHostOrcaHookTrust(hostId, {
      action: 'alwaysTrust',
      repoId: 'repo-a'
    })
    const writeB = mutatePairedHostOrcaHookTrust(hostId, {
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
    const freshTrust: PersistedTrustedOrcaHooks = { 'repo-x': { all: { approvedAt: 42 } } }

    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'ui.get') {
        staleReadStarted = true
        return await staleReadGate.promise
      }
      if (method === 'ui.mutateOrcaHookTrust') {
        return { ui: { trustedOrcaHooks: freshTrust } }
      }
      throw new Error(`Unexpected method: ${method}`)
    })

    const hostId = 'runtime:env-stale-read' as const
    const observed: PersistedTrustedOrcaHooks[] = []
    const unsubscribe = subscribePairedHostOrcaHookTrust(hostId, (trust) => {
      observed.push(trust)
    })

    const staleReadPromise = readPairedHostOrcaHookTrust(hostId, { background: true })
    await vi.waitFor(() => {
      expect(staleReadStarted).toBe(true)
    })

    // Write finishes while the earlier ui.get is still in flight.
    await mutatePairedHostOrcaHookTrust(hostId, { action: 'alwaysTrust', repoId: 'repo-x' })
    staleReadGate.resolve({ ui: { trustedOrcaHooks: {} } })

    const readResult = await staleReadPromise
    unsubscribe()

    expect(readResult).toEqual(freshTrust)
    expect(observed).toEqual([freshTrust])
  })
})
