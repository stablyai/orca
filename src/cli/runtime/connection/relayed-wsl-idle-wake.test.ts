// The relay judges each link by the request that opens it (wsl-host-phone-reach.ts): a status read
// may wake a host Orca stopped idle only once per interval, a person's call always may. An explicit
// CLI call must still wake the host after a status-only wake used up that allowance.
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { RuntimeClient } from '../client'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'

const HOST = 'wsl:Ubuntu'

// The desktop's real gate and idle-stop state. Loaded by path at run time: the CLI's type project
// does not take in the desktop's module graph, which these modules reach.
type Gate = { requireRunningWithoutStart: (environmentId: string, wake: unknown) => Promise<void> }
type GateModule = {
  phoneWakeFor: (method: string | undefined, background?: boolean) => unknown
  WslHostPhoneGate: new (host: {
    statuses: () => readonly never[]
    records: () => readonly { environmentId: string; distro: string }[]
    connector: { get: () => unknown; reachability: () => Promise<string> }
    isEnabled: () => boolean
    hasServerFiles: () => boolean
    wakeIdleStopped: (environmentId: string) => Promise<boolean>
  }) => Gate
}
type IdleStopModule = {
  isWslHostIdleStopped: (environmentId: string) => boolean
  noteWslHostIdleStop: (environmentId: string) => void
  wakeWslHostAfterIdleStop: (environmentId: string, connect: () => Promise<void>) => Promise<void>
}
const hostLifecycle = join(__dirname, '../../../main/wsl/host-lifecycle')
async function loadDesktop(): Promise<[GateModule, IdleStopModule]> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shapes above are those modules' exports.
  const gate = (await import(join(hostLifecycle, 'wsl-host-phone-reach.ts'))) as GateModule
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
  const idle = (await import(join(hostLifecycle, 'wsl-host-idle-stop.ts'))) as IdleStopModule
  return [gate, idle]
}

const { relay } = vi.hoisted(() => {
  const state: {
    gate: null | Gate
    wakeFor: (method: string, background?: boolean) => unknown
    background: boolean[]
  } = {
    gate: null,
    wakeFor: () => 'never',
    background: []
  }
  return { relay: state }
})

vi.mock('../../../main/ipc/runtime-environments/status/runtime-environment-contact-loss', () => ({
  clearRuntimeEnvironmentContactLoss: () => {}
}))
// Each CLI call is a socket of its own, so each relayed request opens its own link on the machine.
vi.mock('../../../shared/remote-runtime/requests/remote-runtime-request-socket', () => ({
  sendRemoteRuntimeRequestOnSocket: async (
    _connection: unknown,
    method: string,
    _params: unknown,
    _timeoutMs: number,
    envelope?: { executionHost?: string; idlePassive?: true },
    validateStatus?: (status: unknown) => void
  ) => {
    // The machine's relay reads the request's own idlePassive tag (mobile-desktop-relay.ts).
    relay.background.push(envelope?.idlePassive === true)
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
        relay.wakeFor(method, envelope?.idlePassive === true)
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
vi.mock('../pairing/runtime-remote-pairing', () => ({
  resolveRemoteConnection: async () => ({
    endpoint: 'ws://windows',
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

describe('a CLI command naming a relayed WSL host Orca stopped idle', () => {
  it('wakes it after a status-only wake used up that allowance, while `orca status` never does', async () => {
    const [{ phoneWakeFor, WslHostPhoneGate }, idle] = await loadDesktop()
    const { isWslHostIdleStopped, noteWslHostIdleStop, wakeWslHostAfterIdleStop } = idle
    relay.wakeFor = phoneWakeFor
    const wakeIdleStopped = vi.fn(async (environmentId: string) => {
      await wakeWslHostAfterIdleStop(environmentId, async () => {})
      return true
    })
    relay.gate = new WslHostPhoneGate({
      statuses: () => [],
      records: () => [{ environmentId: HOST, distro: 'Ubuntu' }],
      // The host answers only while awake; an idle-stopped one only a wake can serve.
      connector: {
        // The gate only tests a bridge for presence before reading reachability.
        get: () => (isWslHostIdleStopped(HOST) ? null : {}),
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

    // `orca status` and `orca open` are probes: they report the host idle or stopped and leave it asleep.
    for (const probe of [() => cli().getCliStatus({ probe: true }), () => cli().openOrca()]) {
      await expect(probe()).rejects.toMatchObject({
        code: 'remote_runtime_unavailable',
        message: expect.stringMatching(/idle or stopped/)
      })
    }
    expect(wakeIdleStopped).toHaveBeenCalledTimes(1)

    // Any other command's status read (terminal send's preflight, say) is a person's: it wakes.
    expect((await cli().getCliStatus()).result.runtime.reachable).toBe(true)
    expect(wakeIdleStopped).toHaveBeenCalledTimes(2)
    await statusOnlyWake()

    // A command that opens with status.get (its compat read) is a person's: it wakes the host.
    const sent = await cli().call('orchestration.send', { to: 'term_1', subject: 's', body: 'b' })
    expect(sent.result).toEqual({ ran: 'orchestration.send' })
    expect(wakeIdleStopped).toHaveBeenCalledTimes(4)

    await statusOnlyWake()
    expect((await cli().call('repo.list')).result).toEqual({ ran: 'repo.list' })
    expect(wakeIdleStopped).toHaveBeenCalledTimes(6)
    await statusOnlyWake()
    expect((await cli().call('status.get')).ok).toBe(true)
    expect(wakeIdleStopped).toHaveBeenCalledTimes(8)
    expect(isWslHostIdleStopped(HOST)).toBe(false)
  })

  it('never wakes it for `orca status` or `orca open`, even with the status allowance unused', async () => {
    const [{ phoneWakeFor, WslHostPhoneGate }, idle] = await loadDesktop()
    const { isWslHostIdleStopped, noteWslHostIdleStop, wakeWslHostAfterIdleStop } = idle
    relay.wakeFor = phoneWakeFor
    relay.background.length = 0
    const host = 'wsl:Fresh'
    const wakeIdleStopped = vi.fn(async (environmentId: string) => {
      await wakeWslHostAfterIdleStop(environmentId, async () => {})
      return true
    })
    // A fresh gate: no status read has woken this host yet.
    relay.gate = new WslHostPhoneGate({
      statuses: () => [],
      records: () => [{ environmentId: host, distro: 'Fresh' }],
      connector: {
        get: () => (isWslHostIdleStopped(host) ? null : {}),
        reachability: async () => (isWslHostIdleStopped(host) ? 'unreachable' : 'available')
      },
      isEnabled: () => true,
      hasServerFiles: () => true,
      wakeIdleStopped
    })
    noteWslHostIdleStop(host)
    const cli = () => new RuntimeClient('/data', 5_000, null, 'relayed-wsl:windows:wsl%3AFresh')

    for (const probe of [() => cli().getCliStatus({ probe: true }), () => cli().openOrca()]) {
      await expect(probe()).rejects.toMatchObject({
        code: 'remote_runtime_unavailable',
        message: expect.stringMatching(/idle or stopped/)
      })
    }
    expect(wakeIdleStopped).not.toHaveBeenCalled()
    expect(relay.background).toEqual([true, true])

    // A person's command still wakes it.
    expect((await cli().call('repo.list')).result).toEqual({ ran: 'repo.list' })
    expect(wakeIdleStopped).toHaveBeenCalledOnce()
  })
})
