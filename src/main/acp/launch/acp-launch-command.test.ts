import { describe, expect, it } from 'vitest'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { DSH_LAUNCH_SPEC } from '../../dsh/dsh-acp-launch-spec'
import { selectAcpHostAccountHomeForCatalog } from './acp-launch-command'
import type { AcpHostBackendInput, AcpLaunchSpec } from './acp-launch-contract'

function specWithHostBackend(
  select: (input: AcpHostBackendInput) => Promise<AgentSessionAccountHome | null>
): AcpLaunchSpec {
  const backendSpec: AcpLaunchSpec = {
    ...DSH_LAUNCH_SPEC,
    installDirectories: () => []
  }
  return {
    ...backendSpec,
    hostBackend: {
      spec: backendSpec,
      pins: () => true,
      select
    }
  }
}

describe('selectAcpHostAccountHomeForCatalog', () => {
  const env = { PATH: '', HOME: '/tmp/orca-acp-catalog-home' }

  it('evicts a rejected selection so the next catalog lookup retries', async () => {
    let calls = 0
    const expected: AgentSessionAccountHome = { variable: 'DSH_HOME', path: '/tmp/dsh-home' }
    const spec = specWithHostBackend(async () => {
      calls += 1
      if (calls === 1) {
        throw new Error('transient probe failure')
      }
      return expected
    })

    await expect(
      selectAcpHostAccountHomeForCatalog(spec, env, '/tmp/state-retry', {}, 1_000)
    ).rejects.toThrow('transient probe failure')

    await expect(
      selectAcpHostAccountHomeForCatalog(spec, env, '/tmp/state-retry', {}, 2_000)
    ).resolves.toEqual(expected)
    expect(calls).toBe(2)

    await expect(
      selectAcpHostAccountHomeForCatalog(spec, env, '/tmp/state-retry', {}, 3_000)
    ).resolves.toEqual(expected)
    expect(calls).toBe(2)
  })

  it('does not evict a newer cache entry when an earlier selection rejects late', async () => {
    let rejectFirst: ((error: Error) => void) | undefined
    const firstStarted = Promise.withResolvers<void>()
    let stateBCalls = 0
    const expected: AgentSessionAccountHome = { variable: 'DSH_HOME', path: '/tmp/dsh-race' }
    const spec = specWithHostBackend((input) => {
      if (input.stateDirectory === '/tmp/state-a') {
        firstStarted.resolve()
        return new Promise<AgentSessionAccountHome | null>((_resolve, reject) => {
          rejectFirst = reject
        })
      }
      stateBCalls += 1
      return Promise.resolve(expected)
    })

    const first = selectAcpHostAccountHomeForCatalog(spec, env, '/tmp/state-a', {}, 1_000)
    await firstStarted.promise

    await expect(
      selectAcpHostAccountHomeForCatalog(spec, env, '/tmp/state-b', {}, 1_000)
    ).resolves.toEqual(expected)

    rejectFirst?.(new Error('late failure'))
    await expect(first).rejects.toThrow('late failure')

    await expect(
      selectAcpHostAccountHomeForCatalog(spec, env, '/tmp/state-b', {}, 2_000)
    ).resolves.toEqual(expected)
    expect(stateBCalls).toBe(1)
  })
})
