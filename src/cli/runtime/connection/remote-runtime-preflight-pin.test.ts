// A CLI call pinned to its preflight runtime must refuse, unsent, when the status read on the
// socket that carries it names another runtime — on the direct remote path and on a relayed
// WSL host, whose pin names the host rather than the machine relaying to it.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { RuntimeClient } from '../client'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'

type Sent = { method: string; executionHost: unknown }

const { state } = vi.hoisted(() => {
  const sentCalls: Sent[] = []
  return {
    state: { runtimeId: 'remote-runtime-a', sent: sentCalls, preflights: 0 }
  }
})

// The socket layer: a status preflight runs first on the socket, and a status the caller
// refuses ends the socket before the call it vets goes out, as the real request socket does.
// A relayed call's preflight names the machine; its own reply names the WSL host.
vi.mock('../../../shared/remote-runtime/requests/remote-runtime-request-socket', () => ({
  sendRemoteRuntimeRequestOnSocket: async (
    _connection: unknown,
    method: string,
    _params: unknown,
    _timeoutMs: number,
    envelope?: { executionHost?: unknown },
    validateStatus?: (status: unknown) => void
  ) => {
    const relayed = envelope?.executionHost !== undefined
    const hostStatus = {
      runtimeId: relayed ? 'wsl-runtime' : state.runtimeId,
      runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
      capabilities: []
    }
    if (validateStatus) {
      state.preflights += 1
      validateStatus({
        id: 's',
        ok: true,
        result: relayed
          ? {
              runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
              capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]
            }
          : hostStatus,
        _meta: { runtimeId: relayed ? 'windows-runtime' : state.runtimeId }
      })
    }
    state.sent.push({ method, executionHost: envelope?.executionHost })
    return {
      id: 'r',
      ok: true,
      result: method === 'status.get' ? hostStatus : { ran: method },
      _meta: { runtimeId: hostStatus.runtimeId }
    }
  }
}))
vi.mock('../pairing/runtime-remote-pairing', () => ({
  resolveRemoteConnection: async () => ({
    endpoint: 'ws://remote',
    credential: 'c',
    hostPublicKeyB64: 'k'
  })
}))
vi.mock('../pairing/recipe-vm-wake-gate', () => ({
  prepareRecipeVmEnvironmentCall: async () => 'ready'
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-usage-record', () => ({
  recordRuntimeEnvironmentUsage: () => {}
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: async () => [{ id: 'windows', name: 'Windows' }]
}))

beforeEach(() => {
  state.runtimeId = 'remote-runtime-a'
  state.sent.length = 0
  state.preflights = 0
})

const directClient = () => new RuntimeClient('/data', 5_000, null, 'remote-env')
const relayedClient = () =>
  new RuntimeClient('/data', 5_000, null, 'relayed-wsl:windows:wsl%3AUbuntu')

describe('a remote call pinned to its preflight runtime', () => {
  it('dispatches on the direct path when the sending socket still names that runtime, even after an earlier status check', async () => {
    const client = directClient()
    await client.getCliStatus()
    state.sent.length = 0
    state.preflights = 0

    await expect(
      client.call(
        'automation.create',
        { skipScheduleSpread: true },
        {
          preflightRuntimeId: 'remote-runtime-a'
        }
      )
    ).resolves.toMatchObject({ ok: true })
    expect(state.preflights).toBeGreaterThan(0)
    expect(state.sent.map((call) => call.method)).toEqual(['automation.create'])
  })

  it('refuses unsent on the direct path when the sending socket names a replacement runtime', async () => {
    const client = directClient()
    await client.getCliStatus()
    state.runtimeId = 'remote-runtime-b'
    state.sent.length = 0

    await expect(
      client.call(
        'automation.create',
        { skipScheduleSpread: true },
        {
          preflightRuntimeId: 'remote-runtime-a'
        }
      )
    ).rejects.toMatchObject({
      code: 'runtime_unavailable',
      data: expect.objectContaining({ requestSent: false })
    })
    expect(state.sent.map((call) => call.method)).toEqual([])
  })

  it('keeps the no-preflight fast path for an unpinned direct call after an earlier status check', async () => {
    const client = directClient()
    await client.getCliStatus()
    state.sent.length = 0
    state.preflights = 0

    await client.call('repo.list')
    expect(state.preflights).toBe(0)
    expect(state.sent.map((call) => call.method)).toEqual(['repo.list'])
  })

  it('pins a relayed call to the WSL host runtime, not the relaying machine', async () => {
    await expect(
      relayedClient().call(
        'automation.create',
        { skipScheduleSpread: true },
        {
          preflightRuntimeId: 'wsl-runtime'
        }
      )
    ).resolves.toMatchObject({ ok: true })
    expect(state.sent.map((call) => call.method)).toEqual(['status.get', 'automation.create'])
  })

  it('refuses a relayed call unsent when the WSL host was replaced since its preflight', async () => {
    await expect(
      relayedClient().call(
        'automation.create',
        { skipScheduleSpread: true },
        {
          preflightRuntimeId: 'wsl-old-runtime'
        }
      )
    ).rejects.toMatchObject({
      code: 'runtime_unavailable',
      data: expect.objectContaining({ requestSent: false })
    })
    expect(state.sent.map((call) => call.method)).toEqual(['status.get'])
  })
})
