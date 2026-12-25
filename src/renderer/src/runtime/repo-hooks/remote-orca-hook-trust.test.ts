import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersistedTrustedOrcaHooks } from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import { RuntimeRpcCallError } from '../rpc/calls/runtime-rpc-result'
import { replaceRuntimeEnvironmentRevisions } from '../rpc/environment-revisions/runtime-environment-revision'

const callRuntimeRpcMock = vi.fn()

vi.mock('../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

import {
  mutatePairedHostOrcaHookTrust,
  readPairedHostOrcaHookTrust,
  subscribePairedHostOrcaHookTrust
} from './remote-orca-hook-trust'

describe('paired host orca.yaml hook trust concurrency invariants', () => {
  beforeEach(() => {
    callRuntimeRpcMock.mockReset()
    replaceRuntimeEnvironmentRevisions([
      { id: 'env-serialize', createdAt: 1 },
      { id: 'env-stale-read', createdAt: 1 },
      { id: 'env-repair', createdAt: 1 }
    ])
  })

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
    const observed: (PersistedTrustedOrcaHooks | null)[] = []
    const unsubscribe = subscribePairedHostOrcaHookTrust(hostId, (trust) => {
      observed.push(trust)
    })

    const staleReadPromise = readPairedHostOrcaHookTrust(hostId, { background: true })
    await vi.waitFor(() => {
      expect(staleReadStarted).toBe(true)
    })

    // Write finishes while the earlier ui.get is still in flight; the reader re-reads fresh state.
    let getCalls = 0
    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'ui.get') {
        getCalls += 1
        return { ui: { trustedOrcaHooks: freshTrust } }
      }
      if (method === 'ui.mutateOrcaHookTrust') {
        return { ui: { trustedOrcaHooks: freshTrust } }
      }
      throw new Error(`Unexpected method: ${method}`)
    })
    await mutatePairedHostOrcaHookTrust(hostId, { action: 'alwaysTrust', repoId: 'repo-x' })
    staleReadGate.resolve({ ui: { trustedOrcaHooks: {} } })

    const readResult = await staleReadPromise
    unsubscribe()

    expect(getCalls).toBe(1)
    expect(readResult).toEqual(freshTrust)
    expect(observed.at(-1)).toEqual(freshTrust)
  })

  it('invalidates cached trust and notifies subscribers with null when a paired environment is re-paired', async () => {
    const hostId = 'runtime:env-repair' as const
    callRuntimeRpcMock.mockResolvedValue({
      ui: { trustedOrcaHooks: { 'repo-1': { all: { approvedAt: 10 } } } }
    })

    const observed: (PersistedTrustedOrcaHooks | null)[] = []
    const unsubscribe = subscribePairedHostOrcaHookTrust(hostId, (trust) => {
      observed.push(trust)
    })

    await readPairedHostOrcaHookTrust(hostId)
    expect(observed).toEqual([{ 'repo-1': { all: { approvedAt: 10 } } }])

    replaceRuntimeEnvironmentRevisions([{ id: 'env-repair', createdAt: 2 }])
    expect(observed).toEqual([{ 'repo-1': { all: { approvedAt: 10 } } }, null])
    unsubscribe()
  })
})
