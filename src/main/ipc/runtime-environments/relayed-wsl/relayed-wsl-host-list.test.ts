// One machine's notice re-reads every paired machine's list: a machine that is just offline then
// answers null, so the window keeps its hosts, and a failed read is retried on its next socket.
import { beforeEach, expect, it, vi } from 'vitest'

type Environment = { id: string; name: string; topodDeployment?: unknown }
const mocks = vi.hoisted(() => ({
  environments: new Array<Environment>(),
  refused: new Set<string>(),
  offline: new Set<string>(),
  request: vi.fn(),
  relistOnNextReady: vi.fn(),
  readsOpen: new Map<string, number>()
}))

vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: async () => mocks.environments
}))
vi.mock('../../../../shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<object>()),
  getPreferredPairedRuntimeConnection: () => ({})
}))
vi.mock('./relayed-wsl-host-calls', () => ({
  relayedWslHostRefusal: (id: string) =>
    mocks.refused.has(id) ? { code: 'remote_runtime_unavailable', message: 'no' } : null,
  relayedWslMachineOffline: (id: string) => mocks.offline.has(id)
}))
vi.mock('./relayed-wsl-host-connection', () => ({
  beginRelayedWslHostListRead: (id: string) => {
    mocks.readsOpen.set(id, (mocks.readsOpen.get(id) ?? 0) + 1)
    return () => mocks.readsOpen.set(id, (mocks.readsOpen.get(id) ?? 0) - 1)
  },
  relayedWslHostConnection: () => ({ request: mocks.request }),
  relistRelayedWslHostsOnNextReady: mocks.relistOnNextReady
}))

const { listRelayedWslHosts } = await import('./relayed-wsl-host-list')

beforeEach(() => {
  mocks.environments = []
  mocks.refused.clear()
  mocks.offline.clear()
  mocks.request.mockReset()
  mocks.relistOnNextReady.mockReset()
  mocks.readsOpen.clear()
})

it('opens a list read only on the machine that announced a change', async () => {
  mocks.environments = ['B', 'A', 'C'].map((id) => ({ id, name: id }))
  mocks.request.mockResolvedValue({ ok: true, result: { hosts: [] } })
  expect(await listRelayedWslHosts('/tmp', 'A')).toEqual([{ pairedEnvironmentId: 'A', hosts: [] }])
  expect([...mocks.readsOpen.keys()]).toEqual(['A'])
  expect(mocks.request).toHaveBeenCalledTimes(1)
})

it('answers null for a paired machine that is offline, and omits one its user disconnected', async () => {
  mocks.environments = [
    { id: 'away', name: 'Away PC' },
    { id: 'disconnected', name: 'Old PC' },
    { id: 'local-wsl', name: 'Ubuntu', topodDeployment: { kind: 'wsl', distro: 'Ubuntu' } }
  ]
  mocks.refused = new Set(['away', 'disconnected', 'local-wsl'])
  mocks.offline = new Set(['away', 'local-wsl'])
  expect(await listRelayedWslHosts('/tmp')).toEqual([{ pairedEnvironmentId: 'away', hosts: null }])
  expect(mocks.request).not.toHaveBeenCalled()
})

it('retries a failed or timed-out read on the machine’s next ready socket', async () => {
  mocks.environments = [
    { id: 'errored', name: 'A' },
    { id: 'timed-out', name: 'B' }
  ]
  mocks.request.mockResolvedValueOnce({ ok: false, error: { code: 'x', message: 'x' } })
  mocks.request.mockRejectedValueOnce(new Error('timeout'))
  expect(await listRelayedWslHosts('/tmp')).toEqual([
    { pairedEnvironmentId: 'errored', hosts: null },
    { pairedEnvironmentId: 'timed-out', hosts: null }
  ])
  expect(mocks.relistOnNextReady.mock.calls).toEqual([['errored'], ['timed-out']])
})

// A read still counted after it settles would keep suppressing that machine's reconnect relist.
it('counts each read in flight until it answers, fails or throws', async () => {
  mocks.environments = [
    { id: 'answered', name: 'A' },
    { id: 'errored', name: 'B' },
    { id: 'threw', name: 'C' }
  ]
  const openDuringRequest = new Array<number | undefined>()
  const settle = [
    { ok: true, result: { hosts: [] } },
    { ok: false, error: { code: 'x', message: 'x' } },
    new Error('timeout')
  ]
  mocks.request.mockImplementation(async () => {
    openDuringRequest.push(mocks.readsOpen.get(mocks.environments[openDuringRequest.length].id))
    const outcome = settle[openDuringRequest.length - 1]
    if (outcome instanceof Error) {
      throw outcome
    }
    return outcome
  })
  await listRelayedWslHosts('/tmp')
  expect(openDuringRequest).toEqual([1, 1, 1])
  expect(Object.fromEntries(mocks.readsOpen)).toEqual({ answered: 0, errored: 0, threw: 0 })
})
