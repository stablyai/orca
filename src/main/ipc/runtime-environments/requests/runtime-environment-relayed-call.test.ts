// callRuntimeEnvironment named a relayed WSL host (`relayed-wsl:<machine>:<host>`) only to throw
// "Unknown environment": every direct caller (media and document previews among them) failed for
// a worktree on a WSL host reached through a paired machine. Such a call now goes on that
// machine's relay, each option mapped explicitly, and anything else keeps its own path.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { toRelayedWslHostEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type * as RelayedCalls from '../relayed-wsl/relayed-wsl-host-calls'

type Sent = {
  method: string
  params: unknown
  timeoutMs: number
  envelope: unknown
  signal: unknown
  send: { idlePassive?: boolean; responseTimeoutMs?: number; onDispatched?: () => void }
}
const { snapshots, disconnected, sent, direct } = vi.hoisted(() => ({
  snapshots: new Map<string, unknown>(),
  disconnected: new Set<string>(),
  sent: new Array<Sent>(),
  direct: new Array<{ environmentId: string; method: string }>()
}))

vi.mock('electron', () => ({ app: { getPath: () => '/data' } }))
vi.mock('../connections/runtime-environment-request-connections', () => ({
  getRuntimeEnvironmentStatusSnapshot: (id: string) => snapshots.get(id) ?? null
}))
vi.mock('../connections/runtime-environment-relay-link', () => ({
  clearRelayDialHolds: () => {}
}))
vi.mock('../connectivity/runtime-environment-manual-disconnect', async (actual) => ({
  ...(await actual<object>()),
  isRuntimeEnvironmentManuallyDisconnected: (id: string) => disconnected.has(id)
}))
// Recorded, then run for real: what the routing asks of the relay.
vi.mock('../relayed-wsl/relayed-wsl-host-calls', async (actual) => {
  const real = await actual<typeof RelayedCalls>()
  return { ...real, relayedWslHostCall: vi.fn(real.relayedWslHostCall) }
})
vi.mock('../relayed-wsl/relayed-wsl-host-connection', () => ({
  relayedWslHostConnection: () => ({
    request: async (
      method: string,
      params: unknown,
      timeoutMs: number,
      envelope: unknown,
      signal: unknown,
      send: Sent['send']
    ) => {
      sent.push({ method, params, timeoutMs, envelope, signal, send })
      send.onDispatched?.()
      return { id: 'r', ok: true, result: { from: 'wsl' }, _meta: { runtimeId: 'wsl-runtime' } }
    }
  })
}))
vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async (_path: string, id: string) => {
    if (id !== 'windows') {
      throw new Error(`Unknown environment: ${id}`)
    }
    return { id, name: 'Windows', pairingRevision: 3, runtimeId: 'windows-runtime' }
  }
}))
vi.mock('../../../../shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<object>()),
  getPreferredPairedRuntimeConnection: () => ({ endpoint: 'ws://windows' })
}))
// The machine's own path: what a non-relayed id still takes.
vi.mock('./runtime-environment-call-queue', () => ({
  enqueueRuntimeCall: async (environmentId: string, method: string) => {
    direct.push({ environmentId, method })
    return { id: 'r', ok: true, result: { from: 'machine' } }
  }
}))
vi.mock('../status/runtime-environment-status-probe', () => ({
  getRuntimeEnvironmentStatus: async (_path: string, selector: string) => {
    direct.push({ environmentId: selector, method: 'status.get' })
    return { id: 'r', ok: true, result: { from: 'machine' } }
  }
}))

const { callRuntimeEnvironment } = await import('./runtime-environment-transport-routing')
const { relayedWslHostCall } = await import('../relayed-wsl/relayed-wsl-host-calls')

const relayedId = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows',
  hostEnvironmentId: 'wsl:Ubuntu'
})
type Options = Parameters<typeof callRuntimeEnvironment>[7]
const call = (options?: Options, extra?: { revision?: number; envelope?: object }) =>
  callRuntimeEnvironment(
    '/data',
    relayedId,
    'files.stat',
    { relativePath: 'a.png' },
    9_000,
    extra?.revision,
    extra?.envelope,
    options
  )

beforeEach(() => {
  snapshots.clear()
  disconnected.clear()
  sent.length = 0
  direct.length = 0
  vi.mocked(relayedWslHostCall).mockClear()
  snapshots.set('windows', {
    verification: 'verified',
    status: { capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY] }
  })
})

describe('callRuntimeEnvironment for a relayed WSL host', () => {
  it('goes on the paired machine’s relay, naming the host, never the machine’s own path', async () => {
    await expect(call()).resolves.toMatchObject({ ok: true, result: { from: 'wsl' } })
    expect(sent).toEqual([
      expect.objectContaining({
        method: 'files.stat',
        params: { relativePath: 'a.png' },
        timeoutMs: 9_000,
        envelope: { executionHost: 'runtime:wsl%3AUbuntu' }
      })
    ])
    expect(direct).toEqual([])
  })

  it('reads a relayed host’s status through the relay too', async () => {
    await callRuntimeEnvironment('/data', relayedId, 'status.get', undefined, 5_000)
    expect(sent.map(({ method }) => method)).toEqual(['status.get'])
    expect(direct).toEqual([])
  })

  it.each<[string, Options, boolean]>([
    ['an untagged call', undefined, false],
    ['a person’s call (wake)', { wake: true }, false],
    ['a preparation marked wake', { preparation: { wake: true } }, false],
    ['a background call', { background: true }, true],
    ['a preparation marked background', { preparation: { background: true } }, true],
    ['an observe-only read', { observeOnly: true }, true],
    ['background with wake: background wins', { background: true, wake: true }, true]
  ])('sends %s idle-passive=%s', async (_case, options, idlePassive) => {
    await call(options)
    expect(sent).toHaveLength(1)
    expect(sent[0].send.idlePassive === true).toBe(idlePassive)
  })

  it.each<[string, Options, boolean]>([
    ['a person’s call', { wake: true }, true],
    ['a preparation marked wake', { preparation: { wake: true } }, true],
    ['an untagged call', undefined, false],
    ['background with wake', { background: true, wake: true }, false]
  ])('tells the relay to wake for %s: %s', async (_case, options, wake) => {
    await call(options)
    expect(vi.mocked(relayedWslHostCall).mock.calls[0][1].wake === true).toBe(wake)
  })

  it('passes the signal, the reply budget and the dispatch callback through', async () => {
    const signal = new AbortController().signal
    const onDispatched = vi.fn()
    await call({ signal, responseTimeoutMs: 1_234, onDispatched })
    expect(sent[0].signal).toBe(signal)
    expect(sent[0].send.responseTimeoutMs).toBe(1_234)
    expect(onDispatched).toHaveBeenCalledTimes(1)
  })

  it('keeps an orchestration receipt key, and refuses a fenced envelope before sending', async () => {
    await call(undefined, { envelope: { orchestrationRequestId: 'op-1' } })
    expect(sent[0].envelope).toEqual({
      executionHost: 'runtime:wsl%3AUbuntu',
      orchestrationRequestId: 'op-1'
    })
    sent.length = 0
    await expect(
      call(undefined, {
        envelope: { orchestrationCapability: 'x', orchestrationRequestId: 'op-2' }
      })
    ).resolves.toMatchObject({ ok: false, error: { code: 'relayed_wsl_unsupported_call' } })
    expect(sent).toEqual([])
  })

  it.each<[string, Options]>([
    ['a request guard', { prepareGuard: async () => () => {} }],
    ['a request preparation', { prepareRequest: (request) => request }],
    ['a no-start preparation', { preparation: { wslStart: 'never' } }],
    ['a recipe VM hold', { preparation: { recipeVmHoldMs: 1_000 } }]
  ])('refuses %s loudly before sending', async (_case, options) => {
    await expect(call(options)).resolves.toMatchObject({
      ok: false,
      error: { code: 'relayed_wsl_unsupported_call' }
    })
    expect(sent).toEqual([])
    expect(direct).toEqual([])
  })

  it('pins the host’s runtime: a call expecting another one refuses before sending', async () => {
    // The host answered once with its runtime, which the next call may pin.
    await expect(call()).resolves.toMatchObject({ ok: true })
    sent.length = 0
    await expect(call({ expectedEnvironmentRuntimeId: 'old-runtime' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'runtime_environment_changed' }
    })
    expect(sent).toEqual([])
    await expect(call({ expectedEnvironmentRuntimeId: 'wsl-runtime' })).resolves.toMatchObject({
      ok: true
    })
    expect(sent).toHaveLength(1)
  })

  it('pins the paired machine’s pairing: a re-pair since refuses before sending', async () => {
    await expect(call(undefined, { revision: 2 })).resolves.toMatchObject({
      ok: false,
      error: { code: 'runtime_environment_changed' }
    })
    expect(sent).toEqual([])
    await expect(call(undefined, { revision: 3 })).resolves.toMatchObject({ ok: true })
    expect(sent).toHaveLength(1)
  })

  it.each([
    [
      'unverified',
      {
        verification: 'checking',
        status: { capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY] }
      }
    ],
    ['without the relay', { verification: 'verified', status: { capabilities: [] } }],
    ['disconnected', null]
  ])('is refused before sending when the machine is %s', async (_case, snapshot) => {
    if (snapshot) {
      snapshots.set('windows', snapshot)
    } else {
      disconnected.add('windows')
    }
    await expect(call()).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/WSL host runs on/) }
    })
    expect(sent).toEqual([])
    expect(direct).toEqual([])
  })
})

describe('callRuntimeEnvironment for any other host', () => {
  it('keeps the machine’s own path, as before', async () => {
    await expect(
      callRuntimeEnvironment('/data', 'windows', 'files.stat', {}, 9_000, undefined, undefined, {
        prepareGuard: async () => () => {}
      })
    ).resolves.toMatchObject({ ok: true, result: { from: 'machine' } })
    await callRuntimeEnvironment('/data', 'windows', 'status.get', undefined, 5_000)
    expect(direct).toEqual([
      { environmentId: 'windows', method: 'files.stat' },
      { environmentId: 'windows', method: 'status.get' }
    ])
    expect(sent).toEqual([])
  })

  it('still fails an id that names no paired host', async () => {
    await expect(callRuntimeEnvironment('/data', 'gone', 'files.stat', {})).rejects.toThrow(
      'Unknown environment: gone'
    )
    expect(sent).toEqual([])
  })
})
