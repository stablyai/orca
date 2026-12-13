// The relay judges each link by the request that opens it (wsl-host-phone-reach.ts): a status read
// may wake a host Orca stopped idle only once per interval, a person's call always may. An explicit
// CLI call must still wake the host after a status-only wake used up that allowance.
import { describe, expect, it, vi } from 'vitest'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import {
  isWslHostIdleStopped,
  noteWslHostIdleStop,
  wakeWslHostAfterIdleStop
} from './wsl-host-idle-stop'
import { ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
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
        ? {
            runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
            capabilities: [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY]
          }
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

describe('a CLI command naming a relayed WSL host Orca stopped idle', () => {
  it('wakes it after a status-only wake used up that allowance, while `orca status` never does', async () => {
    const wakeIdleStopped = vi.fn(async (environmentId: string) => {
      await wakeWslHostAfterIdleStop(environmentId, async () => {})
      return true
    })
    relay.gate = new WslHostPhoneGate({
      statuses: () => [],
      records: () => [{ environmentId: HOST, distro: 'Ubuntu' }],
      // The host answers only while awake; an idle-stopped one only a wake can serve.
      connector: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate only tests a bridge for presence before reading reachability.
        get: () => (isWslHostIdleStopped(HOST) ? null : ({} as never)),
        reachability: async () => (isWslHostIdleStopped(HOST) ? 'unreachable' : 'available')
      },
      isEnabled: () => true,
      hasServerFiles: () => true,
      wakeIdleStopped
    })
    const selector = 'relayed-wsl:windows:wsl%3AUbuntu'
    const cli = () => new RuntimeClient('/data', 5_000, null, selector)
    // A status read (a phone's reconnect probe, say) wakes it, using up the status allowance.
    const statusOnlyWake = async () => {
      noteWslHostIdleStop(HOST)
      await relay.gate!.requireRunningWithoutStart(HOST, phoneWakeFor('status.get'))
      noteWslHostIdleStop(HOST)
    }
    await statusOnlyWake()
    expect(wakeIdleStopped).toHaveBeenCalledTimes(1)

    // `orca status` is a probe: it reports the host idle or stopped and leaves it asleep.
    await expect(cli().getCliStatus()).rejects.toMatchObject({
      code: 'remote_runtime_unavailable',
      message: expect.stringMatching(/idle or stopped/)
    })
    expect(wakeIdleStopped).toHaveBeenCalledTimes(1)

    // A command that opens with status.get (its compat read) is a person's: it wakes the host.
    const sent = await cli().call('orchestration.send', { to: 'term_1', subject: 's', body: 'b' })
    expect(sent.result).toEqual({ ran: 'orchestration.send' })
    expect(wakeIdleStopped).toHaveBeenCalledTimes(2)

    await statusOnlyWake()
    expect((await cli().call('repo.list')).result).toEqual({ ran: 'repo.list' })
    expect(wakeIdleStopped).toHaveBeenCalledTimes(4)
    await statusOnlyWake()
    expect((await cli().call('status.get')).ok).toBe(true)
    expect(wakeIdleStopped).toHaveBeenCalledTimes(6)
    expect(isWslHostIdleStopped(HOST)).toBe(false)
  })
})
