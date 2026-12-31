// A paired desktop/web client's call naming a host, through the desktop's real socket handler,
// registry and dispatcher: relayed only to this desktop's own WSL hosts, only for methods this
// desktop registers and would let the client run, and never pairing or desktop control.
import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod } from '../core'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import { STATUS_METHODS } from '../methods/host-management/status'
import { BOT_METHODS } from '../methods/bots'
import { CLIENT_EVENT_METHODS } from '../methods/client-events/client-events'
import { devicePrincipalOf } from './pairing/device-principal'
import type { DeviceEntry } from './pairing/device-entry'
import { OrcaRuntimeRpcServer } from './runtime-rpc'

const method = (name: string, permission: 'workspace' | 'pairing-admin' | 'desktop-control') =>
  defineMethod({
    name,
    permission,
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: () => ({ ranHere: true })
  })

const methods = [
  ...STATUS_METHODS,
  ...BOT_METHODS,
  ...CLIENT_EVENT_METHODS,
  method('test.workspace', 'workspace'),
  method('test.pairingAdmin', 'pairing-admin'),
  method('test.desktopControl', 'desktop-control'),
  method('pairing.test', 'workspace'),
  method('mobileRelay.test', 'workspace'),
  defineMethod({
    name: 'settings.update',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: () => ({ ranHere: true })
  }),
  defineMethod({
    name: 'settings.mutateAgentLaunch',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: () => ({ ranHere: true })
  })
]
const OWN_WSL = 'runtime:wsl-ubuntu'
const OTHER_SERVER = 'runtime:paired-mac'

function desktop(options: { relays?: boolean } = {}) {
  const server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    methods,
    userDataPath: mkdtempSync(join(tmpdir(), 'runtime-client-relay-'))
  })
  server['parts'].identity.load()
  const registry = server['parts'].identity.deviceRegistry!
  const forward = vi.fn()
  const isOwnWslHost = vi.fn(async (environmentId: string) => environmentId === 'wsl-ubuntu')
  if (options.relays !== false) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission reads only these members of the relay.
    vi.spyOn(server['parts'].serverRelay, 'relay', 'get').mockReturnValue({
      runtimeHosts: { owns: isOwnWslHost },
      binaryLanes: { expect: () => () => {} },
      forward,
      localRequestFor: () => null,
      forwardClientCapabilities: () => {},
      phonesChanged: () => {}
    } as never)
  }
  const socketOf = (row: DeviceEntry & { token?: string }, browser: boolean) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields of a signed-in socket.
    ({
      connectionId: `socket-${row.deviceId}`,
      device: { ...devicePrincipalOf(row), deviceToken: row.token },
      transcriptHashB64: null,
      clientCapabilities: [],
      // A browser tab's WebSocket upgrade carries an Origin; the desktop app's does not.
      transport: { transport: 'direct', ...(browser ? { hasUpgradeOrigin: true } : {}) }
    }) as unknown as AuthenticatedMobileSocket
  const call = async (
    row: DeviceEntry & { token?: string },
    name: string,
    executionHost?: unknown,
    encrypted = true,
    browser = false,
    params?: unknown
  ) => {
    const replies: {
      ok: boolean
      result?: unknown
      error?: { code: string }
    }[] = []
    await server['parts'].webSocketRequests.handle(
      JSON.stringify({
        id: `${name}-${randomUUID()}`,
        method: name,
        ...(executionHost === undefined ? {} : { executionHost }),
        ...(params === undefined ? {} : { params })
      }),
      (reply: string) => void replies.push(JSON.parse(reply)),
      () => true,
      undefined,
      undefined,
      encrypted ? null : (row.token ?? null),
      encrypted ? socketOf(row, browser) : undefined
    )
    return replies.at(-1)
  }
  return { server, registry, forward, isOwnWslHost, call }
}

type Outcome = 'relayed' | 'ran-here' | `refused:${string}`

function outcomeOf(
  reply: { ok: boolean; result?: unknown; error?: { code: string } } | undefined,
  forward: ReturnType<typeof vi.fn>
): Outcome {
  if (forward.mock.calls.length > 0) {
    return 'relayed'
  }
  if (reply?.ok) {
    return 'ran-here'
  }
  return `refused:${reply?.error?.code ?? 'no-reply'}`
}

describe('relay admission for paired clients', () => {
  // scope × method class × host ownership
  it.each([
    // A directly paired desktop/web client.
    ['runtime', 'test.workspace', OWN_WSL, 'relayed'],
    ['runtime', 'test.workspace', OTHER_SERVER, 'refused:forbidden'],
    ['runtime', 'test.workspace', 'local', 'ran-here'],
    ['runtime', 'test.workspace', 42, 'refused:invalid_argument'],
    ['runtime', 'test.unregistered', OWN_WSL, 'refused:forbidden'],
    ['runtime', 'test.pairingAdmin', OWN_WSL, 'refused:forbidden'],
    ['runtime', 'test.desktopControl', OWN_WSL, 'refused:forbidden'],
    ['runtime', 'pairing.test', OWN_WSL, 'refused:forbidden'],
    ['runtime', 'mobileRelay.test', OWN_WSL, 'refused:forbidden'],
    // Granted desktop control here still never carries it to a host.
    ['runtime+desktop-control', 'test.desktopControl', OWN_WSL, 'refused:forbidden'],
    ['runtime+desktop-control', 'test.workspace', OWN_WSL, 'relayed'],
    // A runtime child relayed in from elsewhere never chains on.
    ['runtime-child', 'test.workspace', OWN_WSL, 'refused:forbidden'],
    // Phones keep their own path: not on the phone table means never relayed.
    ['mobile', 'test.workspace', OWN_WSL, 'refused:forbidden'],
    ['mobile', 'pairing.test', OWN_WSL, 'refused:forbidden']
  ] as const)('%s calling %s on %s is %s', async (scope, name, executionHost, expected) => {
    const { registry, forward, call } = desktop()
    const parent = registry.addDevice('Laptop', 'runtime')
    const row =
      scope === 'mobile'
        ? registry.addDevice('Phone', 'mobile')
        : scope === 'runtime-child'
          ? registry.upsertDelegatedMobileDevices(parent, [
              { phoneKey: 'k', name: 'Child', scope: 'runtime' }
            ])[0]!
          : scope === 'runtime+desktop-control'
            ? registry.addDevice('Granted', 'runtime', 'network', ['desktop-control'])
            : parent
    const outcome = outcomeOf(await call(row, name, executionHost), forward)
    expect(outcome).toBe(expected)
    if (expected === 'relayed') {
      expect(forward.mock.calls[0]![0]).toMatchObject({
        delegatedScope: 'runtime',
        deviceId: row.deviceId
      })
      expect(forward.mock.calls[0]![1]).toBe('wsl-ubuntu')
    }
  })

  it('refuses retryably, relaying nothing, while this computer cannot read its host list', async () => {
    const { registry, forward, isOwnWslHost, call } = desktop()
    const laptop = registry.addDevice('Laptop', 'runtime')
    isOwnWslHost.mockRejectedValueOnce(new Error('EBUSY'))
    expect(outcomeOf(await call(laptop, 'test.workspace', OWN_WSL), forward)).toBe(
      'refused:remote_runtime_unavailable'
    )
  })

  it('never relays a token-only socket, or from a desktop that does not relay', async () => {
    const plain = desktop()
    const laptop = plain.registry.addDevice('Laptop', 'runtime')
    expect(
      outcomeOf(await plain.call(laptop, 'test.workspace', OWN_WSL, false), plain.forward)
    ).toBe('refused:remote_runtime_unavailable')
    const noRelay = desktop({ relays: false })
    const other = noRelay.registry.addDevice('Laptop', 'runtime')
    expect(outcomeOf(await noRelay.call(other, 'test.workspace', OWN_WSL), noRelay.forward)).toBe(
      'refused:remote_runtime_unavailable'
    )
  })
})

// A paired client lists a WSL host's bots and follows its events through the same admission as
// its workspaces: only this desktop's own WSL host, only from a directly paired client.
describe('bot calls a paired client names a host for', () => {
  it.each([
    ['bots.list', OWN_WSL, 'runtime', 'relayed'],
    ['runtime.clientEvents.subscribe', OWN_WSL, 'runtime', 'relayed'],
    ['bots.list', OTHER_SERVER, 'runtime', 'refused:forbidden'],
    ['runtime.clientEvents.subscribe', OTHER_SERVER, 'runtime', 'refused:forbidden'],
    ['bots.list', OWN_WSL, 'runtime-child', 'refused:forbidden']
  ] as const)('%s on %s from a %s client is %s', async (name, host, scope, expected) => {
    const { registry, forward, call } = desktop()
    const parent = registry.addDevice('Laptop', 'runtime')
    const row =
      scope === 'runtime-child'
        ? registry.upsertDelegatedMobileDevices(parent, [
            { phoneKey: 'k', name: 'Child', scope: 'runtime' }
          ])[0]!
        : parent
    expect(outcomeOf(await call(row, name, host), forward)).toBe(expected)
  })
})

describe('browser-only relay refusal for scoped permission mutations', () => {
  it.each([
    { type: 'project-permission', projectId: 'proj-1', choice: 'full-access' },
    { type: 'project-permission-remove', projectId: 'proj-1' },
    { type: 'folder-permission', folderPath: '/srv/guarded', choice: 'full-access' },
    { type: 'folder-permission-remove', folderPath: '/srv/guarded' }
  ] as const)(
    'refuses relayed browser settings.mutateAgentLaunch $type while still relaying desktop apps',
    async (params) => {
      const { registry, forward, call } = desktop()
      const laptop = registry.addDevice('Laptop', 'runtime')
      expect(
        outcomeOf(
          await call(laptop, 'settings.mutateAgentLaunch', OWN_WSL, true, true, params),
          forward
        )
      ).toBe('refused:forbidden')
      expect(
        outcomeOf(
          await call(laptop, 'settings.mutateAgentLaunch', OWN_WSL, true, false, params),
          forward
        )
      ).toBe('relayed')
    }
  )

  it('continues relaying non-scoped settings.mutateAgentLaunch mutations from paired browsers', async () => {
    const { registry, forward, call } = desktop()
    const laptop = registry.addDevice('Laptop', 'runtime')
    expect(
      outcomeOf(
        await call(laptop, 'settings.mutateAgentLaunch', OWN_WSL, true, true, {
          type: 'default',
          agent: 'codex'
        }),
        forward
      )
    ).toBe('relayed')
  })
})
