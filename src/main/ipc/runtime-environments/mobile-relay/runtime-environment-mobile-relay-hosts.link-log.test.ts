// Each client link to one of this computer's WSL hosts logs what opened it and whether that woke
// the host, so a host restarting after an idle stop can be traced; never the call's params.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ idle: new Set<string>() }))
const mocks = vi.hoisted(() => ({
  // A person's call wakes an idle-stopped host while it prepares; a poll leaves it asleep.
  prepare: vi.fn(
    async (
      _path: string,
      id: string,
      preparation: { background?: boolean }
    ): Promise<{
      environment: { id: string; pairingRevision: number }
      before: { id: string }
      wokenPairingRevision: number | null
    }> => {
      if (!preparation.background) {
        state.idle.delete(id)
      }
      return {
        environment: { id, pairingRevision: 1 },
        before: { id },
        wokenPairingRevision: null
      }
    }
  )
}))

vi.mock('../managed-orcad/runtime-environment-managed-tunnel', () => ({
  prepareManagedRuntimeRequest: mocks.prepare
}))
vi.mock('../../../wsl/host-lifecycle/wsl-host-idle-stop', async (actual) => ({
  ...(await actual<object>()),
  isWslHostIdleStopped: (id: string) => state.idle.has(id)
}))
vi.mock('./relayable-runtime-environments', () => ({
  findRelayableEnvironment: async (_userDataPath: string, id: string) => ({
    environment: { id },
    reach: 'ready'
  }),
  listRelayableEnvironments: async () => []
}))
vi.mock('../catalog/runtime-environment-registry-root', () => ({
  getRuntimeEnvironmentRegistryRoot: () => '/tmp/orca-relay-hosts-test'
}))

import { createRuntimeEnvironmentMobileRelayHosts } from './runtime-environment-mobile-relay-hosts'

let debug: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  state.idle.clear()
  debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
})
afterEach(() => debug.mockRestore())

const linkLogs = (): unknown[] =>
  debug.mock.calls
    .filter((call) => call[0] === '[mobile-relay] link to host opened')
    .map((c) => c[1])

it('logs a person’s call that woke an idle-stopped host', async () => {
  state.idle.add('wsl:Ubuntu')
  const hosts = createRuntimeEnvironmentMobileRelayHosts()

  await hosts.resolve('wsl:Ubuntu', 'hostedReview.forBranch', undefined, false).catch(() => null)

  expect(linkLogs()).toEqual([
    { host: 'wsl:Ubuntu', method: 'hostedReview.forBranch', background: false, wokeHost: true }
  ])
})

it('logs a poll that left the host asleep', async () => {
  state.idle.add('wsl:Ubuntu')
  const hosts = createRuntimeEnvironmentMobileRelayHosts()

  await hosts.resolve('wsl:Ubuntu', 'repo.list', undefined, true).catch(() => null)

  expect(linkLogs()).toEqual([
    { host: 'wsl:Ubuntu', method: 'repo.list', background: true, wokeHost: false }
  ])
})

it('logs nothing for a lookup that opens no link', async () => {
  const hosts = createRuntimeEnvironmentMobileRelayHosts()

  await hosts.resolve('wsl:Ubuntu').catch(() => null)

  expect(linkLogs()).toEqual([])
})

it('logs a call that woke a VM host by re-pairing it', async () => {
  // The VM's wake re-paired it: the prepared entry carries the revision the wake produced.
  mocks.prepare.mockResolvedValueOnce({
    environment: { id: 'vm:dev', pairingRevision: 7 },
    before: { id: 'vm:dev' },
    wokenPairingRevision: 7
  })
  const hosts = createRuntimeEnvironmentMobileRelayHosts()

  await hosts.resolve('vm:dev', 'terminal.create', undefined, false).catch(() => null)

  expect(linkLogs()).toEqual([
    { host: 'vm:dev', method: 'terminal.create', background: false, wokeHost: true }
  ])
})

it('keeps only a name’s worth of an overlong method', async () => {
  const hosts = createRuntimeEnvironmentMobileRelayHosts()

  await hosts.resolve('wsl:Ubuntu', 'x'.repeat(10_000), undefined, true).catch(() => null)

  expect(linkLogs()).toEqual([
    { host: 'wsl:Ubuntu', method: `${'x'.repeat(80)}…`, background: true, wokeHost: false }
  ])
})
