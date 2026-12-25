// `--environment relayed-wsl:<serverId>:<hostId>` reaches a paired machine's WSL host through that
// machine, and never runs a call on the machine itself in the host's place.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { RuntimeClient } from '../client'
import { relayedRefusalForCli } from './relayed-wsl-route'

type Sent = { method: string; params: unknown; executionHost: unknown }

const { machine, wslHost, sent, personAsked, dialed, recorded, nextReply } = vi.hoisted(() => {
  const capabilities: string[] = []
  const hostStatus = { runtimeProtocolVersion: 1, capabilities: ['wsl-host-capability'] }
  const sentCalls: Sent[] = []
  const askedMethods: string[] = []
  const dialedSelectors: (string | null)[] = []
  const usage: [string, unknown][] = []
  const reply: { value: null | ((method: string, params: unknown) => unknown) } = { value: null }
  return {
    machine: { capabilities, protocol: 1 },
    wslHost: hostStatus,
    sent: sentCalls,
    personAsked: askedMethods,
    dialed: dialedSelectors,
    recorded: usage,
    nextReply: reply
  }
})

// The socket layer: the machine answers status first on the socket, and a status the caller
// refuses ends the socket before the call it vets goes out, as the real request socket does.
vi.mock('../../../shared/remote-runtime/requests/remote-runtime-request-socket', () => ({
  sendRemoteRuntimeRequestOnSocket: async (
    _connection: unknown,
    method: string,
    params: unknown,
    _timeoutMs: number,
    envelope?: { executionHost?: unknown; personAsked?: unknown },
    validateStatus?: (status: unknown) => void,
    _signal?: unknown,
    _capabilities?: unknown,
    requestSelection?: { paramsForStatus: (status: unknown) => unknown }
  ) => {
    const machineStatus = {
      runtimeProtocolVersion: machine.protocol,
      minCompatibleRuntimeClientVersion: 0,
      capabilities: machine.capabilities
    }
    validateStatus?.({
      id: 's',
      ok: true,
      result: machineStatus,
      _meta: { runtimeId: 'windows-runtime' }
    })
    // As the real socket does, a selection is made from the status read on this socket: the machine's.
    const sentParams = requestSelection ? requestSelection.paramsForStatus(machineStatus) : params
    sent.push({ method, params: sentParams, executionHost: envelope?.executionHost })
    if (envelope?.personAsked) {
      personAsked.push(method)
    }
    const reply = nextReply.value?.(method, params)
    const result = method === 'status.get' ? { ...wslHost } : { ran: method }
    return reply ?? { id: 'r', ok: true, result, _meta: { runtimeId: 'wsl-runtime' } }
  }
}))
vi.mock('../pairing/runtime-remote-pairing', () => ({
  resolveRemoteConnection: async (_path: string, _code: string | null, selector: string | null) => {
    dialed.push(selector)
    return { endpoint: `ws://${selector}`, credential: 'c', hostPublicKeyB64: 'k' }
  }
}))
vi.mock('../pairing/recipe-vm-wake-gate', () => ({
  prepareRecipeVmEnvironmentCall: async () => 'ready'
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-usage-record', () => ({
  recordRuntimeEnvironmentUsage: (_path: string, selector: string, usage: unknown) =>
    recorded.push([selector, usage])
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: async () => [{ id: 'windows', name: 'Windows' }]
}))
vi.mock('../../../shared/remote-runtime/protocol/protocol-compat', () => ({
  evaluateRuntimeCompat: (input: { serverProtocolVersion?: number }) =>
    input.serverProtocolVersion === 99 ? { kind: 'blocked' } : { kind: 'compatible' },
  describeRuntimeCompatBlock: () => 'blocked'
}))

const SELECTOR = 'relayed-wsl:windows:wsl%3AUbuntu'
const client = () => new RuntimeClient('/data', 5_000, null, SELECTOR)

beforeEach(() => {
  machine.capabilities = [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]
  sent.length = 0
  dialed.length = 0
  recorded.length = 0
  nextReply.value = null
  wslHost.runtimeProtocolVersion = 1
  wslHost.capabilities = ['wsl-host-capability']
  machine.protocol = 1
})

describe('a call under a relayed WSL host selector', () => {
  it('fails closed on a machine that does not relay, so nothing runs on that machine', async () => {
    machine.capabilities = []
    const runtime = client()
    for (const method of ['status.get', 'repo.list']) {
      await expect(runtime.call(method)).rejects.toMatchObject({
        code: 'remote_runtime_unavailable',
        message: expect.stringMatching(/Windows needs an Orca update/)
      })
    }
    expect(sent).toEqual([])
  })

  it('dials the machine and names the WSL host on every call, its status read included', async () => {
    const runtime = client()
    await runtime.call('status.get')
    await runtime.call('repo.list')
    await runtime.call('worktree.ps')
    expect(dialed.every((selector) => selector === 'windows')).toBe(true)
    expect(sent).toEqual(
      ['status.get', 'repo.list', 'worktree.ps'].map((method) => ({
        method,
        params: undefined,
        executionHost: 'runtime:wsl%3AUbuntu'
      }))
    )
    // Usage is recorded on the machine, under its own runtime, never the WSL host's.
    expect(recorded.length).toBeGreaterThan(0)
    expect(
      recorded.every(
        ([id, usage]) => id === 'windows' && JSON.stringify(usage).includes('windows-runtime')
      )
    ).toBe(true)
  })

  it('says a person asked with one call per command, never a status read', async () => {
    nextReply.value = () => ({
      id: 'r',
      ok: false,
      error: { code: 'remote_runtime_unavailable', message: 'down' },
      _meta: { runtimeId: 'windows-runtime' }
    })
    personAsked.length = 0
    await expect(client().call('repo.list')).rejects.toThrow()
    expect(personAsked).toEqual(['ui.getJiraQuickFilters'])
    personAsked.length = 0
    await expect(client().getCliStatus({ probe: true })).rejects.toThrow()
    expect(personAsked).toEqual([])
    nextReply.value = null
  })

  it('selects params and checks compat against the WSL host’s own status, not the machine’s', async () => {
    const runtime = client()
    const selection = {
      paramsForStatus: (status: unknown) => ({
        seen:
          typeof status === 'object' && status !== null && 'capabilities' in status
            ? status.capabilities
            : null
      })
    }
    await runtime.call('repo.list', undefined, { requestSelection: selection })
    expect(sent).toEqual([
      { method: 'status.get', params: undefined, executionHost: 'runtime:wsl%3AUbuntu' },
      {
        method: 'repo.list',
        params: { seen: ['wsl-host-capability'] },
        executionHost: 'runtime:wsl%3AUbuntu'
      }
    ])
    // The host's status is read once, as the direct path checks once; later calls go straight out.
    sent.length = 0
    await runtime.call('worktree.ps')
    expect(sent.map((call) => call.method)).toEqual(['worktree.ps'])

    wslHost.runtimeProtocolVersion = 99
    sent.length = 0
    await expect(client().call('repo.list')).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(sent.map((call) => call.method)).toEqual(['status.get'])
  })

  it('names the machine and how to start a stopped host when the machine can’t reach it', async () => {
    nextReply.value = () => ({
      id: 'r',
      ok: false,
      error: {
        code: 'remote_runtime_unavailable',
        message: 'The WSL host Ubuntu is stopped. Start it on your computer.'
      },
      _meta: { runtimeId: 'windows-runtime' }
    })
    const failure = await client()
      .call('repo.list')
      .catch((error: unknown) => error)
    expect(failure).toMatchObject({
      code: 'remote_runtime_unavailable',
      message: expect.stringMatching(
        /^Windows can’t reach this WSL host.*start it in Orca on Windows/
      )
    })
    expect(failure instanceof Error ? failure.message : '').not.toContain('your computer')
  })

  it('refuses, unsent, a selection that must come from the socket that sends the call', async () => {
    const paramsForStatus = vi.fn()
    await expect(
      client().call('repo.list', undefined, {
        requestSelection: { paramsForStatus, separateSocketRefusal: 'Not on this route.' }
      })
    ).rejects.toMatchObject({ message: 'Not on this route.', data: { requestSent: false } })
    expect(paramsForStatus).not.toHaveBeenCalled()
    expect(sent).toEqual([])
  })

  it('reads the WSL host’s status afresh for every call that selects params from it', async () => {
    const runtime = client()
    const selection = {
      paramsForStatus: (status: unknown) =>
        typeof status === 'object' && status !== null && 'capabilities' in status
          ? status.capabilities
          : null
    }
    await runtime.call('repo.list', undefined, { requestSelection: selection })
    wslHost.capabilities = ['restarted-host-capability']
    await runtime.call('repo.list', undefined, { requestSelection: selection })
    expect(sent.filter((call) => call.method === 'repo.list').map((call) => call.params)).toEqual([
      ['wsl-host-capability'],
      ['restarted-host-capability']
    ])
  })

  it('refuses a machine whose own protocol this client can’t speak, sending nothing', async () => {
    machine.protocol = 99
    await expect(client().call('repo.list')).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(sent).toEqual([])
  })

  it('wakes an unreachable host with a person’s read before a call that selects from its status', async () => {
    let asleep = true
    nextReply.value = (method) => {
      if (method !== 'status.get' && method !== 'ui.getJiraQuickFilters') {
        return null
      }
      if (method === 'ui.getJiraQuickFilters') {
        asleep = false
        return null
      }
      return asleep
        ? {
            id: 'r',
            ok: false,
            error: { code: 'remote_runtime_unavailable', message: 'idle' },
            _meta: { runtimeId: 'windows-runtime' }
          }
        : null
    }
    const selection = { paramsForStatus: () => ({ selected: true }) }
    await client().call('worktree.create', undefined, { requestSelection: selection })
    expect(sent.map((call) => [call.method, call.params])).toEqual([
      ['status.get', undefined],
      ['ui.getJiraQuickFilters', undefined],
      ['status.get', undefined],
      ['worktree.create', { selected: true }]
    ])
  })

  it('keeps the WSL host’s own words when the host, not the machine, refused', () => {
    const fromHost = {
      id: 'r',
      ok: false as const,
      error: { code: 'remote_runtime_unavailable', message: 'The repo is on a stopped volume.' },
      _meta: { runtimeId: 'wsl-runtime' }
    }
    expect(relayedRefusalForCli(fromHost, { name: 'Windows', runtimeId: 'windows-runtime' })).toBe(
      fromHost
    )
  })
})
