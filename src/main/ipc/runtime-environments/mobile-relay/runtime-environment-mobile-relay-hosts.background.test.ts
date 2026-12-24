// E9: a relayed link opened by a request its client tagged a poll prepares the host as background,
// which never wakes a WSL host Orca stopped idle; a person's request prepares it as a call.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  // Only what it was asked to prepare matters here; the rest of the open is not under test.
  prepare: vi.fn(async (..._args: unknown[]) => ({
    environment: { id: 'wsl-1' },
    before: { id: 'wsl-1' },
    wokenPairingRevision: null
  })),
  call: vi.fn(async (..._args: unknown[]) => ({ id: 'x', ok: true, result: {} }))
}))

vi.mock('../requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: mocks.call
}))
vi.mock('../managed-orcad/runtime-environment-managed-tunnel', () => ({
  prepareManagedRuntimeRequest: mocks.prepare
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

beforeEach(() => mocks.prepare.mockClear())

function lastPreparation(): unknown {
  return mocks.prepare.mock.calls.at(-1)?.[2]
}

describe('preparing a relayed WSL host for the request that opens its link', () => {
  it('prepares it as background for a request its client tagged a poll', async () => {
    const hosts = createRuntimeEnvironmentMobileRelayHosts()
    await hosts.resolve('wsl-1', 'repo.list', undefined, true).catch(() => null)
    expect(lastPreparation()).toMatchObject({ wslStart: 'never', background: true })
  })

  it('prepares it as a call for a person’s untagged request', async () => {
    const hosts = createRuntimeEnvironmentMobileRelayHosts()
    await hosts.resolve('wsl-1', 'repo.list', undefined, false).catch(() => null)
    expect(lastPreparation()).toMatchObject({ wslStart: 'never' })
    expect(lastPreparation()).not.toHaveProperty('background')
  })

  it('says a person asked only when their client did', async () => {
    const hosts = createRuntimeEnvironmentMobileRelayHosts()
    await hosts.resolve('wsl-1', 'repo.list', undefined, false, 'computer', true).catch(() => null)
    expect(lastPreparation()).toMatchObject({ wslStart: 'never', personAsked: true })
    await hosts.resolve('wsl-1', 'repo.list', undefined, false, 'computer').catch(() => null)
    expect(lastPreparation()).not.toHaveProperty('personAsked')
  })

  it('words its refusal for a paired desktop client as another computer, and a phone’s as before', async () => {
    const hosts = createRuntimeEnvironmentMobileRelayHosts()
    await hosts.resolve('wsl-1', 'repo.list', undefined, false, 'computer').catch(() => null)
    expect(lastPreparation()).toMatchObject({ wslStart: 'never', audience: 'computer' })
    await hosts.resolve('wsl-1', 'repo.list', undefined, false, 'phone').catch(() => null)
    expect(lastPreparation()).not.toHaveProperty('audience')
  })
})

describe('a call the desktop makes on a relayed client’s behalf', () => {
  const lastCallOptions = (): unknown => mocks.call.mock.calls.at(-1)?.[7]

  it('words a refusal for a paired desktop client as another computer, and a phone’s as before', async () => {
    const hosts = createRuntimeEnvironmentMobileRelayHosts()
    await hosts.call({ environmentId: 'wsl-1' }, 'browser.tabCreate', {}, { audience: 'computer' })
    expect(lastCallOptions()).toMatchObject({
      preparation: { wslStart: 'never', audience: 'computer' }
    })
    await hosts.call({ environmentId: 'wsl-1' }, 'browser.tabCreate', {}, { audience: 'phone' })
    expect(lastCallOptions()).toMatchObject({ preparation: { wslStart: 'never' } })
    expect(lastCallOptions()).not.toHaveProperty('preparation.audience')
  })
})
