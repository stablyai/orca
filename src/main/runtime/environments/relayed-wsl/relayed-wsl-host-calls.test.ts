// A relayed WSL host is called only through a paired machine that said it relays this client: an
// older one ignores `executionHost` and would run the call on itself.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '#shared/remote-runtime/relay/mobile-desktop-relay-contract'
import {
  parseRelayedWslHostEnvironmentId,
  toRelayedWslHostEnvironmentId
} from '#shared/remote-runtime/relay/relayed-wsl-host-id'

const { snapshots, sent, disconnected, replyMeta, refusal, rejection } = vi.hoisted(() => {
  const calls: unknown[][] = []
  const refusal: { next: { code: string; message: string } | null } = { next: null }
  const rejection: { next: Error | null } = { next: null }
  return {
    rejection,
    snapshots: new Map<string, unknown>(),
    sent: calls,
    disconnected: new Set<string>(),
    replyMeta: { runtimeId: 'wsl-runtime' },
    refusal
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
  beginRelayedWslHostListRead: () => () => {},
  relistRelayedWslHostsOnNextReady: () => {},
  relayedWslHostConnection: (environmentId: string, connection: unknown) => ({
    request: async (...args: unknown[]) => {
      const options = args.at(-1)
      if (
        typeof options === 'object' &&
        options !== null &&
        'prepareGuard' in options &&
        typeof options.prepareGuard === 'function'
      ) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test guard deliberately ignores the connection value, as the plugin consent guard does.
        const commit = await options.prepareGuard(undefined as never)
        commit()
      }
      sent.push([environmentId, connection, ...args])
      const thrown = rejection.next
      rejection.next = null
      if (thrown) {
        throw thrown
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
vi.mock('#shared/remote-runtime/host-store/runtime-environment-store', () => ({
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
vi.mock('#shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<object>()),
  getPreferredPairedRuntimeConnection: (environment: { id: string }) => ({ via: environment.id })
}))

const { callRelayedWslHost } = await import('./relayed-wsl-host-calls')
const { listRelayedWslHosts } = await import('./relayed-wsl-host-list')
const { relayedWslHostsFrom } = await import('#shared/remote-runtime/relay/relayed-wsl-host-rows')
const { forgetRelayedWslHostIdleMarksExcept } = await import('./relayed-wsl-host-idle-marks')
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
  forgetRelayedWslHostIdleMarksExcept(new Set())
  clearRelayedWslHostRuntimeIdsForTests()
  replyMeta.runtimeId = 'wsl-runtime'
  refusal.next = null
  rejection.next = null
})

describe('relayed WSL host calls', () => {
  it('refuses a relayed mutation before it reaches the paired machine', async () => {
    snapshots.set('windows', relaying([RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]))

    await expect(
      callRelayedWslHost('/data', target, {
        method: 'worktree.create',
        prepareGuard: async () => () => {
          throw new Error('consent revoked')
        }
      })
    ).rejects.toThrow('consent revoked')
    expect(sent).toEqual([])
  })

  it('refuses a disconnected machine, and sends a vouched one the call naming its host', async () => {
    snapshots.set('windows', relaying([RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]))
    disconnected.add('windows')
    expect(await callRelayedWslHost('/data', target, { method: 'repo.list' })).toMatchObject({
      ok: false,
      error: { code: 'runtime_manually_disconnected', data: { requestSent: false } }
    })
    disconnected.clear()
    await listRelayedWslHosts('/data')
    sent.length = 0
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
        // Untagged and not listed idle: the machine counts it as use of the host.
        { idlePassive: false }
      ]
    ])
  })

  it('wakes no host for an untagged call sent before its machine listed its hosts', async () => {
    snapshots.set('windows', relaying([RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]))
    await callRelayedWslHost('/data', target, { method: 'repo.list' })
    refusal.next = { code: 'internal_error', message: 'the list failed' }
    await listRelayedWslHosts('/data')
    await callRelayedWslHost('/data', target, { method: 'repo.list' })
    const calls = sent.filter((args) => args[2] === 'repo.list')
    expect(calls.map((args) => args.at(-1))).toEqual([{ idlePassive: true }, { idlePassive: true }])
  })

  it('wakes the host for a click made before its machine listed its hosts', async () => {
    snapshots.set('windows', relaying([RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]))
    // The machine wakes a host for a status read only rarely, so another read goes first.
    await callRelayedWslHost('/data', target, { method: 'status.get', wake: true })
    await callRelayedWslHost('/data', target, { method: 'repo.list', wake: true })
    expect(sent.map((args) => [args[2], args.at(-1)])).toEqual([
      ['ui.get', { idlePassive: false }],
      ['status.get', { idlePassive: false }],
      ['repo.list', { idlePassive: false }]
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
          },
          {
            hostId: 'runtime:wsl-idle',
            label: 'Idle',
            relay: 'ready',
            wsl: { distro: 'Alpine', idle: true }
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
      },
      {
        environmentId: toRelayedWslHostEnvironmentId({
          pairedEnvironmentId: 'windows',
          hostEnvironmentId: 'wsl-idle'
        }),
        pairedEnvironmentId: 'windows',
        pairedName: 'Windows',
        label: 'Idle',
        distro: 'Alpine',
        relay: 'ready',
        idle: true
      }
    ])
    expect(parseRelayedWslHostEnvironmentId(rows[0]!.environmentId)).toEqual(target)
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
})
