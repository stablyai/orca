// One machine's notice re-reads every paired machine's list: a machine that is just offline then
// answers null, so the window keeps its hosts, and a failed read is retried on its next socket.
import { beforeEach, expect, it, vi } from 'vitest'

type Environment = { id: string; name: string; orcadDeployment?: unknown }
const mocks = vi.hoisted(() => ({
  environments: new Array<Environment>(),
  refused: new Set<string>(),
  offline: new Set<string>(),
  request: vi.fn(),
  relistOnNextReady: vi.fn()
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
  beginRelayedWslHostListRead: () => () => {},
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
})

it('answers null for a paired machine that is offline, and omits one its user disconnected', async () => {
  mocks.environments = [
    { id: 'away', name: 'Away PC' },
    { id: 'disconnected', name: 'Old PC' },
    { id: 'local-wsl', name: 'Ubuntu', orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } }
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
