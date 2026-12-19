// `orca host list --include-wsl` lists each paired machine's own WSL hosts from that machine's catalog. Listing
// never names a WSL host in `executionHost`, so it reaches none and never wakes a stopped distro.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { MOBILE_RELAY_HOSTS_LIST_METHOD } from '../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { HandlerContext } from '../dispatch/dispatch'
import { ENVIRONMENT_HANDLERS } from './environment'

type Sent = { endpoint: string; method: string; envelope: { executionHost?: unknown } | undefined }

const { sent, machines } = vi.hoisted(() => {
  const calls: Sent[] = []
  return { sent: calls, machines: new Map<string, { capabilities: string[]; offline?: boolean }>() }
})

vi.mock('../../shared/remote-runtime/requests/remote-runtime-request-socket', () => ({
  sendRemoteRuntimeRequestOnSocket: async (
    connection: { endpoint: string },
    method: string,
    _params: unknown,
    _timeoutMs: number,
    envelope?: { executionHost?: unknown },
    validateStatus?: (status: unknown) => void
  ) => {
    const machine = machines.get(connection.endpoint)
    if (!machine || machine.offline) {
      throw Object.assign(new Error('unreachable'), { code: 'remote_runtime_unavailable' })
    }
    validateStatus?.({
      id: 's',
      ok: true,
      result: { capabilities: machine.capabilities },
      _meta: { runtimeId: `${connection.endpoint}-runtime` }
    })
    sent.push({ endpoint: connection.endpoint, method, envelope })
    return {
      id: 'r',
      ok: true,
      result: {
        hosts: [
          {
            hostId: 'runtime:wsl%3AUbuntu',
            label: 'Ubuntu',
            relay: 'ready',
            stoppedOnDesktop: true,
            wsl: { distro: 'Ubuntu' }
          },
          {
            hostId: 'runtime:wsl%3ADebian',
            label: 'Debian',
            // As its machine lists a host it stopped idle: nothing answers there until it wakes.
            relay: 'unavailable',
            wsl: { distro: 'Debian', idle: true }
          },
          // The machine's other paired servers are not its WSL hosts.
          { hostId: 'runtime:other-server', label: 'Other', relay: 'ready' }
        ]
      },
      _meta: { runtimeId: `${connection.endpoint}-runtime` }
    }
  }
}))
vi.mock('../runtime/pairing/runtime-remote-pairing', () => ({
  resolveRemoteConnection: async (_path: string, _code: string | null, id: string) => ({
    endpoint: id,
    credential: 'c',
    hostPublicKeyB64: 'k'
  })
}))
vi.mock('../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: async () => [
    { id: 'windows', name: 'Windows' },
    { id: 'old-pc', name: 'Old PC' },
    { id: 'laptop', name: 'Laptop' },
    { id: 'vm', name: 'Recipe VM', source: 'ephemeral-vm' },
    { id: 'box', name: 'Managed box', orcadDeployment: { kind: 'ssh' } }
  ]
}))

const localClient = {
  call: async (method: string) => {
    if (method === 'ssh.listTargetSummaries') {
      return { id: 'l', ok: true, result: { targets: [] }, _meta: { runtimeId: 'local' } }
    }
    return { id: 'l', ok: true, result: { hostPlatform: 'darwin' }, _meta: { runtimeId: 'local' } }
  }
}

async function hostList(): Promise<{
  hosts: Record<string, unknown>[]
  relayedWslUnknown?: string[]
}> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    const ctx = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host list calls only `call` on this machine's client, which the fake answers.
      client: localClient as unknown as HandlerContext['client'],
      flags: new Map<string, string | boolean>([['include-wsl', true]]),
      json: true,
      cwd: '/',
      rawArgs: []
    } satisfies HandlerContext
    await ENVIRONMENT_HANDLERS['host list']!(ctx)
    return JSON.parse(String(log.mock.calls[0]?.[0])).result
  } finally {
    log.mockRestore()
  }
}

beforeEach(() => {
  sent.length = 0
  machines.clear()
  machines.set('windows', { capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY] })
  machines.set('old-pc', { capabilities: [] })
  machines.set('laptop', { capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY], offline: true })
})

describe('host list’s relayed WSL hosts', () => {
  it('reads only each machine’s catalog, never naming a WSL host in executionHost', async () => {
    await hostList()
    expect(sent.length).toBeGreaterThan(0)
    for (const call of sent) {
      expect(call.method).toBe(MOBILE_RELAY_HOSTS_LIST_METHOD)
      expect(call.envelope?.executionHost).toBeUndefined()
    }
    // A machine that does not relay this client is not even asked for its list.
    expect(sent.map((call) => call.endpoint)).toEqual(['windows'])
  })

  it('lists each WSL host with its selector and state, and says which machines it could not ask', async () => {
    const result = await hostList()
    const wsl = result.hosts.filter((host) => host.kind === 'wsl')
    expect(wsl).toEqual([
      {
        kind: 'wsl',
        name: 'Ubuntu on Windows',
        id: 'relayed-wsl:windows:wsl%3AUbuntu',
        selector: "--environment 'relayed-wsl:windows:wsl%3AUbuntu'",
        platform: 'linux',
        server: 'Windows',
        state: 'stopped'
      },
      expect.objectContaining({ name: 'Debian on Windows', state: 'idle' })
    ])
    // An older machine has no relayed hosts; an unreachable desktop may have some we can't see now.
    // A recipe VM or a managed server never relays, so it is not asked, even while it is offline.
    expect(result.relayedWslUnknown).toEqual(['Laptop'])
  })
})
