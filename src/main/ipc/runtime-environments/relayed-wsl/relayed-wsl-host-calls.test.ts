// A relayed WSL host is called only through a paired machine that said it relays this client: an
// older one ignores `executionHost` and would run the call on itself.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import {
  parseRelayedWslHostEnvironmentId,
  toRelayedWslHostEnvironmentId
} from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

const { snapshots, sent, disconnected, replyMeta, refusal, thrown } = vi.hoisted(() => {
  const calls: unknown[][] = []
  const refusal: { next: { code: string; message: string } | null } = { next: null }
  const thrown: { next: Error | null } = { next: null }
  return {
    snapshots: new Map<string, unknown>(),
    sent: calls,
    disconnected: new Set<string>(),
    replyMeta: { runtimeId: 'wsl-runtime' },
    refusal,
    thrown
  }
})
vi.mock('../connections/runtime-environment-request-connections', () => ({
  getRuntimeEnvironmentStatusSnapshot: (id: string) => snapshots.get(id) ?? null
}))
const { holdsCleared } = vi.hoisted(() => {
  const cleared: (string | undefined)[] = []
  return { holdsCleared: cleared }
})
vi.mock('../connections/runtime-environment-relay-link', () => ({
  clearRelayDialHolds: (environmentId?: string) => holdsCleared.push(environmentId)
}))
vi.mock('./relayed-wsl-host-connection', () => ({
  relayedWslHostConnection: (environmentId: string, connection: unknown) => ({
    request: async (...args: unknown[]) => {
      sent.push([environmentId, connection, ...args])
      const failure = thrown.next
      thrown.next = null
      if (failure) {
        throw failure
      }
      const error = refusal.next
      refusal.next = null
      if (error) {
        return { id: 'r', ok: false, error, _meta: { runtimeId: 'windows-runtime' } }
      }
      const result = args[0] === 'status.get' ? { runtimeId: 'wsl-runtime' } : { hosts: [] }
      return { id: 'r', ok: true, result, _meta: { ...replyMeta } }
    }
  })
}))
vi.mock('../connectivity/runtime-environment-manual-disconnect', () => ({
  isRuntimeEnvironmentManuallyDisconnected: (id: string) => disconnected.has(id)
}))
vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async (_path: string, id: string) => ({
    id,
    name: 'Windows',
    pairingRevision: 3,
    runtimeId: 'windows-runtime'
  }),
  listEnvironments: async () => [
    { id: 'windows', name: 'Windows' },
    { id: 'old-mac', name: 'Old Mac' }
  ]
}))
vi.mock('../../../../shared/remote-runtime/host-catalog/runtime-environments', () => ({
  getPreferredPairedRuntimeConnection: (environment: { id: string }) => ({ via: environment.id })
}))

const { callRelayedWslHost, connectRelayedWslHost } = await import('./relayed-wsl-host-calls')
const { listRelayedWslHosts, relayedWslHostsFrom } = await import('./relayed-wsl-host-list')
const { clearRelayedWslHostRuntimeIdsForTests } = await import('./relayed-wsl-host-runtime-ids')

const relaying = (capabilities: string[], verification = 'verified') => ({
  verification,
  status: { capabilities }
})
const target = { pairedEnvironmentId: 'windows', hostEnvironmentId: 'wsl:Ubuntu' }

beforeEach(() => {
  snapshots.clear()
  sent.length = 0
  disconnected.clear()
  clearRelayedWslHostRuntimeIdsForTests()
  replyMeta.runtimeId = 'wsl-runtime'
})

describe('relayed WSL host calls', () => {
  it.each([
    ['no status yet', undefined, /isn’t connected/],
    [
      'an unverified status',
      relaying([RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY], 'checking'),
      /isn’t connected/
    ],
    // Its Orca quit: the last answer still names the relay, but nothing answers now.
    [
      'an offline machine',
      relaying([RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY], 'unavailable'),
      /isn’t connected/
    ],
    ['an older machine', relaying([]), /needs an Orca update/]
  ])('refuses without sending on %s', async (_case, snapshot, message) => {
    if (snapshot) {
      snapshots.set('windows', snapshot)
    }
    const response = await callRelayedWslHost('/data', target, { method: 'repo.list' })
    expect(response).toMatchObject({
      ok: false,
      error: { code: 'remote_runtime_unavailable', message: expect.stringMatching(message) }
    })
    expect(sent).toEqual([])
  })

  it('refuses a disconnected machine, and sends a vouched one the call naming its host', async () => {
    snapshots.set('windows', relaying([RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]))
    disconnected.add('windows')
    expect(await callRelayedWslHost('/data', target, { method: 'repo.list' })).toMatchObject({
      ok: false,
      error: { code: 'runtime_manually_disconnected' }
    })
    disconnected.clear()
    await callRelayedWslHost('/data', target, { method: 'repo.list', params: { a: 1 } })
    expect(sent).toEqual([
      [
        'windows',
        { via: 'windows' },
        'repo.list',
        { a: 1 },
        15_000,
        { executionHost: 'runtime:wsl%3AUbuntu' },
        undefined,
        { idlePassive: undefined }
      ]
    ])
  })

  it('lists only a vouched machine’s well-formed WSL rows, under ids naming both', async () => {
    snapshots.set('windows', relaying([RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]))
    await listRelayedWslHosts('/data')
    // The machine that never vouched is not even asked.
    expect(sent.map((args) => args[0])).toEqual(['windows'])

    const rows = relayedWslHostsFrom(
      { id: 'windows', name: 'Windows' },
      {
        hosts: [
          {
            hostId: 'runtime:wsl%3AUbuntu',
            label: 'Ubuntu',
            relay: 'ready',
            wsl: { distro: 'Ubuntu' }
          },
          { hostId: 'runtime:paired-mac', label: 'Mac', relay: 'ready' },
          { hostId: 'ssh:box', label: 'Box', relay: 'ready', wsl: { distro: 'Box' } },
          { hostId: 'runtime:x', label: 'X', relay: 'sure', wsl: { distro: 'X' } },
          {
            hostId: 'runtime:wsl-old',
            label: 'Old',
            relay: 'ready',
            wsl: { distro: 'Debian', clientsNeedUpdate: true }
          }
        ]
      }
    )
    expect(rows).toEqual([
      {
        environmentId: toRelayedWslHostEnvironmentId(target),
        pairedEnvironmentId: 'windows',
        pairedName: 'Windows',
        label: 'Ubuntu',
        distro: 'Ubuntu',
        relay: 'ready'
      },
      {
        environmentId: toRelayedWslHostEnvironmentId({
          pairedEnvironmentId: 'windows',
          hostEnvironmentId: 'wsl-old'
        }),
        pairedEnvironmentId: 'windows',
        pairedName: 'Windows',
        label: 'Old',
        distro: 'Debian',
        relay: 'ready',
        needsUpdate: true
      }
    ])
    expect(parseRelayedWslHostEnvironmentId(rows[0]!.environmentId)).toEqual(target)
  })

  it('reads no other environment id as relayed', () => {
    expect(parseRelayedWslHostEnvironmentId('windows')).toBeNull()
    expect(parseRelayedWslHostEnvironmentId('relayed-wsl:windows')).toBeNull()
    expect(parseRelayedWslHostEnvironmentId('relayed-wsl:a:b:c')).toBeNull()
    expect(parseRelayedWslHostEnvironmentId('relayed-wsl:%E0%A4%A:b')).toBeNull()
  })

  it('refuses a call made for an older pairing, or expecting a runtime it cannot have seen', async () => {
    snapshots.set('windows', relaying([RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]))
    const call = { method: 'repo.list', expectedEnvironmentPairingRevision: 2 }
    expect(await callRelayedWslHost('/data', target, call)).toMatchObject({
      ok: false,
      error: { code: 'runtime_environment_changed' }
    })
    const expecting = { method: 'repo.list', expectedEnvironmentRuntimeId: 'windows-runtime' }
    expect(await callRelayedWslHost('/data', target, expecting)).toMatchObject({
      ok: false,
      error: { code: 'runtime_environment_changed' }
    })
    expect(sent).toEqual([])
    await callRelayedWslHost('/data', target, {
      method: 'repo.list',
      expectedEnvironmentPairingRevision: 3
    })
    expect(sent).toHaveLength(1)
  })

  it('accepts a runtime expectation only once the host answered status with that runtime', async () => {
    snapshots.set('windows', relaying([RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]))
    const expecting = { method: 'repo.list', expectedEnvironmentRuntimeId: 'wsl-runtime' }
    expect(await callRelayedWslHost('/data', target, expecting)).toMatchObject({ ok: false })
    await callRelayedWslHost('/data', target, { method: 'status.get' })
    expect(await callRelayedWslHost('/data', target, expecting)).toMatchObject({ ok: true })
    const stale = { method: 'repo.list', expectedEnvironmentRuntimeId: 'older-runtime' }
    expect(await callRelayedWslHost('/data', target, stale)).toMatchObject({
      ok: false,
      error: { code: 'runtime_environment_changed' }
    })
    expect(sent.map((args) => args[2])).toEqual(['status.get', 'repo.list'])
  })

  it('follows the host’s runtime across a restart from any reply, never the machine’s own', async () => {
    snapshots.set('windows', relaying([RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]))
    await callRelayedWslHost('/data', target, { method: 'status.get' })
    replyMeta.runtimeId = 'wsl-restarted'
    await callRelayedWslHost('/data', target, { method: 'repo.list' })
    // A reply the paired machine answered itself names its own runtime.
    replyMeta.runtimeId = 'windows-runtime'
    await callRelayedWslHost('/data', target, { method: 'repo.list' })
    const pinned = (runtimeId: string) =>
      callRelayedWslHost('/data', target, {
        method: 'repo.list',
        expectedEnvironmentRuntimeId: runtimeId
      })
    expect(await pinned('wsl-restarted')).toMatchObject({ ok: true })
    expect(await pinned('wsl-runtime')).toMatchObject({ ok: false })
  })

  it('names the machine, not "your computer", when the machine can’t reach its host', async () => {
    snapshots.set('windows', relaying([RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]))
    refusal.next = {
      code: 'remote_runtime_unavailable',
      message: 'The WSL host Ubuntu is stopped. … on your computer.'
    }
    const response = await callRelayedWslHost('/data', target, { method: 'terminal.create' })
    expect(response).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/start it in Orca on Windows/) }
    })
    expect(JSON.stringify(response)).not.toContain('your computer')
  })

  it('never updates a host it reaches through another computer', async () => {
    snapshots.set('windows', relaying([RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]))
    for (const method of ['updater.check', 'updater.download', 'updater.install']) {
      expect(await callRelayedWslHost('/data', target, { method })).toMatchObject({
        ok: false,
        error: { code: 'forbidden' }
      })
    }
    expect(sent).toEqual([])
  })

  it('lifts its machine’s Relay dial hold on a Connect aimed at the relayed host', async () => {
    snapshots.set('windows', relaying([RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]))
    await connectRelayedWslHost('/data', target)
    expect(holdsCleared).toEqual(['windows'])
    expect(sent.map((args) => args[2])).toEqual(['status.get'])
  })

  it('propagates deliveryUnknown on post-send transport failures and omits it for pre-send or status.get', async () => {
    snapshots.set('windows', relaying([RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]))

    thrown.next = new RemoteRuntimeClientError('remote_runtime_unavailable', 'Connection lost', {
      deliveryUnknown: true
    })
    expect(
      await callRelayedWslHost('/data', target, { method: 'bots.items.owner.comment' })
    ).toEqual({
      id: 'bots.items.owner.comment',
      ok: false,
      error: { code: 'remote_runtime_unavailable', message: 'Connection lost' },
      deliveryUnknown: true,
      _meta: { runtimeId: 'windows-runtime' }
    })

    thrown.next = new RemoteRuntimeClientError('remote_runtime_unavailable', 'Offline')
    const unsent = await callRelayedWslHost('/data', target, {
      method: 'bots.items.owner.comment'
    })
    expect(unsent).toEqual({
      id: 'bots.items.owner.comment',
      ok: false,
      error: { code: 'remote_runtime_unavailable', message: 'Offline' },
      _meta: { runtimeId: 'windows-runtime' }
    })

    thrown.next = new RemoteRuntimeClientError('remote_runtime_unavailable', 'Connection lost', {
      deliveryUnknown: true
    })
    const statusDrop = await callRelayedWslHost('/data', target, { method: 'status.get' })
    expect(statusDrop).toEqual({
      id: 'status.get',
      ok: false,
      error: { code: 'remote_runtime_unavailable', message: 'Connection lost' },
      _meta: { runtimeId: 'windows-runtime' }
    })
  })
})
