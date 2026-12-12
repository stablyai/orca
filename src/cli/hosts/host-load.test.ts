import { afterEach, expect, it, vi } from 'vitest'
import type { PersistedRuntimeEnvironment } from '../../shared/remote-runtime/host-catalog/runtime-environment-schemas'
import { resolveEnvironmentFromStore } from '../../shared/remote-runtime/host-store/runtime-environment-selection'
import type { RuntimeClient } from '../runtime/client'
import {
  readHostLoads,
  SWEEP_TIMEOUT_MS,
  type HostLoadRow,
  type HostLoadSweepDependencies
} from './host-load'

const SWEEP = new Map([['all', true]])
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a sweep reads only userDataPath.
const caller = { userDataPath: '/unused' } as RuntimeClient

const answering: ReturnType<HostLoadSweepDependencies['createClient']> = {
  call: async () => ({
    result: {
      collectedAt: 1,
      platform: 'linux',
      memory: { totalBytes: 8, availableBytes: 4 },
      cpu: { coreCount: 2, busyRatio: 0.5, sampleMs: 200, loadAverage1m: 1 },
      agents: { live: 0, working: 0 }
    }
  })
}

afterEach(() => {
  vi.useRealTimers()
})

it('settles a server that never answers by one deadline and stops its call', async () => {
  vi.useFakeTimers()
  const stopped = vi.fn()
  const dependencies: HostLoadSweepDependencies = {
    listServers: async () => [{ id: '00000000-0000-4000-8000-000000000001', name: 'stalled' }],
    createClient: (_userDataPath, environmentId) =>
      environmentId === null
        ? answering
        : {
            // A transport whose own timer restarts per phase never gives up on its own.
            call: async (_method, _params, options) => {
              options?.signal?.addEventListener('abort', stopped, { once: true })
              return await new Promise<never>(() => {})
            }
          }
  }
  let rows: HostLoadRow[] | undefined
  void readHostLoads(caller, SWEEP, dependencies).then((settled) => {
    rows = settled
  })

  await vi.advanceTimersByTimeAsync(SWEEP_TIMEOUT_MS)

  expect(rows?.map((row) => ('load' in row ? 'load' : row.unavailable))).toEqual([
    'load',
    'timeout'
  ])
  expect(stopped).toHaveBeenCalledTimes(1)
})

it('gives each server a bare selector that reaches that server alone', async () => {
  const servers = [
    { id: '00000000-0000-4000-8000-000000000002', name: 'build server' },
    { id: '00000000-0000-4000-8000-000000000003', name: 'gpu' },
    { id: '00000000-0000-4000-8000-000000000004', name: 'gpu' }
  ]
  const rows = await readHostLoads(caller, SWEEP, {
    listServers: async () => servers,
    createClient: () => answering
  })

  for (const { host } of rows.slice(1)) {
    const [flag, selector, ...rest] = host.selector.split(' ')
    expect([flag, rest]).toEqual(['--environment', []])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selection reads only id and name.
    const store = { environments: servers as unknown as PersistedRuntimeEnvironment[] }
    expect(resolveEnvironmentFromStore(store, selector!).id).toBe(host.id)
  }
})
