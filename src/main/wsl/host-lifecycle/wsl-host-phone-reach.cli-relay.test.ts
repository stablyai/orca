// The relay judges each link by the request that opens it (wsl-host-phone-reach.ts): a status read
// may wake a host Orca stopped idle only once per interval, a person's call always may. An explicit
// CLI call must still wake the host after a status-only wake used up that allowance.
import { describe, expect, it, vi } from 'vitest'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { noteWslHostIdleStop, wakeWslHostAfterIdleStop } from './wsl-host-idle-stop'
import { phoneWakeFor, WslHostPhoneGate } from './wsl-host-phone-reach'
import { RuntimeClient } from '../../../cli/runtime/client'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'

const HOST = 'wsl:Ubuntu'

const { relay } = vi.hoisted(() => {
  const state: {
    gate: null | Pick<WslHostPhoneGate, 'requireRunningWithoutStart'>
  } = { gate: null }
  return { relay: state }
})

vi.mock('../../ipc/runtime-environments/status/runtime-environment-contact-loss', () => ({
  clearRuntimeEnvironmentContactLoss: () => {}
}))
// Each CLI call is a socket of its own, so each relayed request opens its own link on the machine.
vi.mock('../../../shared/remote-runtime/requests/remote-runtime-request-socket', () => ({
  sendRemoteRuntimeRequestOnSocket: async (
    _connection: unknown,
    method: string,
    _params: unknown,
    _timeoutMs: number,
    envelope?: { executionHost?: string },
    validateStatus?: (status: unknown) => void
  ) => {
    validateStatus?.({
      id: 's',
      ok: true,
      result: {
        runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
        capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]
      },
      _meta: { runtimeId: 'windows-runtime' }
    })
    try {
      await relay.gate!.requireRunningWithoutStart(
        decodeURIComponent(envelope!.executionHost!.slice('runtime:'.length)),
        phoneWakeFor(method)
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        id: 'r',
        ok: false,
        error: { code: 'remote_runtime_unavailable', message },
        _meta: { runtimeId: 'windows-runtime' }
      }
    }
    const result =
      method === 'status.get'
        ? { runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION }
        : { ran: method }
    return { id: 'r', ok: true, result, _meta: { runtimeId: 'wsl-runtime' } }
  }
}))
vi.mock('../../../cli/runtime/pairing/runtime-remote-pairing', () => ({
  resolveRemoteConnection: async () => ({
    endpoint: 'ws://windows',
    credential: 'c',
    hostPublicKeyB64: 'k'
  })
}))
vi.mock('../../../cli/runtime/pairing/recipe-vm-wake-gate', () => ({
  prepareRecipeVmEnvironmentCall: async () => 'ready'
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-usage-record', () => ({
  recordRuntimeEnvironmentUsage: () => {}
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: async () => [{ id: 'windows', name: 'Windows' }]
}))

describe('an explicit CLI call to a relayed WSL host Orca stopped idle', () => {
  it('still wakes it after a status-only wake, once the host idled again', async () => {
    const wakeIdleStopped = vi.fn(async (environmentId: string) => {
      await wakeWslHostAfterIdleStop(environmentId, async () => {})
      return true
    })
    relay.gate = new WslHostPhoneGate({
      statuses: () => [],
      records: () => [{ environmentId: HOST, distro: 'Ubuntu' }],
      // No bridge: nothing answers an idle-stopped host, so only a wake could serve a call.
      connector: { get: () => null, reachability: async () => 'unreachable' },
      isEnabled: () => true,
      hasServerFiles: () => true,
      wakeIdleStopped
    })
    const selector = 'relayed-wsl:windows:wsl%3AUbuntu'
    noteWslHostIdleStop(HOST)
    // A status read (`orca status`, a phone's reconnect probe) wakes it, using up its allowance.
    await new RuntimeClient('/data', 5_000, null, selector).call('status.get')
    expect(wakeIdleStopped).toHaveBeenCalledTimes(1)

    noteWslHostIdleStop(HOST)
    const response = await new RuntimeClient('/data', 5_000, null, selector).call('repo.list')
    expect(response.result).toEqual({ ran: 'repo.list' })
    expect(wakeIdleStopped).toHaveBeenCalledTimes(2)
  })
})
