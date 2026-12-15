import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { PairedServerListItem } from '../../../src/shared/rpc-contract/paired-server-asks-params'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { publishHostBots } from './host-bot-store'
import { phoneBotSchema, type PhoneBot } from './host-bots-operations'
import { hostBotsKey } from './host-bots-read'

const mockState = vi.hoisted(() => {
  const state: {
    relayHosts: readonly MobileRelayHost[] | null
    relayHostsHookCalls: Array<RpcClient | null>
    allClients: Array<{ hostId: string; client: RpcClient }>
    catalog: Array<{ id: string; name: string; publicKeyB64: string; personalName?: string }>
  } = {
    relayHosts: null,
    relayHostsHookCalls: [],
    allClients: [],
    catalog: []
  }
  return state
})

vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback?: string) => fallback ?? ''
}))

const mockHostGates = { hostCapabilities: [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY] }
const mockRpcContext = { getAllClients: () => mockState.allClients }

vi.mock('../components/host-connection/host-protocol-gates-context', () => ({
  useOptionalHostProtocolGates: () => mockHostGates
}))

vi.mock('../transport/connection/client-context', () => ({
  useOptionalRpcClientContext: () => mockRpcContext
}))

vi.mock('../host-catalog/host-store', () => ({
  loadHostCatalog: vi.fn(async () => mockState.catalog)
}))

vi.mock('../worktree/execution-hosts/relay-hosts-feed', () => ({
  useRelayHosts: (client: RpcClient | null) => {
    mockState.relayHostsHookCalls.push(client)
    return client ? mockState.relayHosts : null
  },
  relayHostsFeed: () => ({
    getAllSnapshot: () => mockState.relayHosts
  })
}))

import { readHostPairing } from './mobile-paired-server-pairing-cache'
import {
  fingerprintPublicKeyB64,
  resetMobilePairedServerMentionsCacheForTests,
  useMobilePairedServerMentions
} from './use-mobile-paired-server-mentions'
import type { MentionBot } from '../session/native-chat/composer/menus/use-mobile-native-chat-mention-bots'

function makePhoneBot(id: string, name: string, paused = false): PhoneBot {
  return phoneBotSchema.parse({
    id,
    name,
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    avatar: null,
    paused,
    agent: 'codex',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null
  })
}

function makeFakeClient(
  handler: (
    method: string,
    params: unknown,
    executionHost?: string
  ) => Promise<RpcResponse> | RpcResponse
): { client: RpcClient; calls: Array<{ method: string; executionHost?: string }> } {
  const calls: Array<{ method: string; executionHost?: string }> = []
  const client: RpcClient = {
    sendRequest: vi.fn(async (method, params, options) => {
      const executionHost = options?.envelope?.executionHost
      calls.push({ method, executionHost })
      return handler(method, params, executionHost)
    }),
    subscribe: vi.fn(() => () => {}),
    updateTerminalSubscriptionViewport: vi.fn(),
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 1000,
    getGeneration: () => 1,
    carriesRpcEnvelope: () => true,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  return { client, calls }
}

const ok = (result: unknown): RpcResponse => ({ id: '1', ok: true, result })
const methodNotFound = (): RpcResponse => ({
  id: '1',
  ok: false,
  error: { code: 'method_not_found', message: 'not found' }
})

const serverItem = (
  environmentId: string,
  serverKey: string | null,
  supported: boolean | null = true
): PairedServerListItem => ({
  environmentId,
  serverName: environmentId,
  serverKey,
  access: 'allowed',
  supported
})

let renderer: ReactTestRenderer | undefined

function mountHook(initial: {
  open: boolean
  enabled: boolean
  client: RpcClient | null
  hostKey: string | null
  pairedHostId: string | null
  executionHost?: ExecutionHostId
}) {
  let latest: readonly MentionBot[] = []
  let renders = 0
  function Probe(props: typeof initial) {
    renders += 1
    latest = useMobilePairedServerMentions(props)
    return null
  }
  act(() => {
    renderer = create(createElement(Probe, initial))
  })
  return {
    value: () => latest,
    renders: () => renders,
    update: (next: typeof initial) => {
      act(() => {
        renderer?.update(createElement(Probe, next))
      })
    }
  }
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeEach(() => {
  resetMobilePairedServerMentionsCacheForTests()
  mockState.relayHosts = null
  mockState.relayHostsHookCalls = []
  mockState.allClients = []
  mockState.catalog = []
})

afterEach(() => {
  if (renderer) {
    act(() => renderer?.unmount())
    renderer = undefined
  }
})

const publishBots = (pairedHostId: string, execHost: string, bots: PhoneBot[]) =>
  publishHostBots(hostBotsKey(pairedHostId, execHost), { bots, hideBotCreated: false })

describe('useMobilePairedServerMentions', () => {
  it('does zero RPC work while @ is closed and emits outbound relayed servers (including dimmed offline ones) on open', async () => {
    const { client, calls } = makeFakeClient((method, _params, execHost) => {
      if (method === 'status.get') {
        return ok({ hostDescriptor: { installationId: 'inst-mac' }, machineName: 'Local Mac' })
      }
      if (method === 'bots.roster') {
        return ok({
          bots:
            execHost === 'runtime:env-online' ? [{ id: 'srv-1', specialty: 'Cloud triage' }] : []
        })
      }
      return methodNotFound()
    })

    mockState.relayHosts = [
      {
        hostId: 'runtime:env-online',
        label: 'Cloud Box',
        health: 'available',
        relay: 'ready',
        installationId: 'inst-cloud'
      },
      {
        hostId: 'runtime:env-offline',
        label: 'Sleepy Box',
        health: 'disconnected',
        relay: 'unavailable',
        installationId: 'inst-sleepy'
      }
    ]
    publishBots('mac-1', 'runtime:env-online', [makePhoneBot('srv-1', 'Cloud Bot')])
    publishBots('mac-1', 'runtime:env-offline', [makePhoneBot('srv-2', 'Offline Bot')])

    const base = {
      enabled: true,
      client,
      hostKey: hostBotsKey('mac-1', 'local'),
      pairedHostId: 'mac-1'
    }
    const mounted = mountHook({ ...base, open: false })
    await flushMicrotasks()
    expect(calls).toEqual([])
    expect(mockState.relayHostsHookCalls).toEqual([null])
    expect(mounted.value()).toEqual([])

    const rendersBeforePublish = mounted.renders()
    act(() => publishBots('other-host', 'local', [makePhoneBot('unrelated', 'Unrelated')]))
    expect(mounted.renders()).toBe(rendersBeforePublish)

    mounted.update({ ...base, open: true })
    await flushMicrotasks()
    expect(mounted.value()).toEqual([
      expect.objectContaining({
        key: `${hostBotsKey('mac-1', 'runtime:env-online')}\0srv-1`,
        id: 'srv-1',
        name: 'Cloud Bot',
        server: 'env-online',
        hostLabel: 'Cloud Box',
        purpose: 'Cloud triage'
      }),
      expect.objectContaining({
        key: `${hostBotsKey('mac-1', 'runtime:env-offline')}\0srv-2`,
        id: 'srv-2',
        name: 'Offline Bot',
        server: 'env-offline',
        hostLabel: 'Sleepy Box',
        hostOffline: true
      })
    ])
  })

  it('discovers paired client hosts (Local Mac) when viewing a relayed server and caches reads for 60s', async () => {
    const { client: desktopClient, calls } = makeFakeClient((method, _params, execHost) => {
      if (method === 'status.get') {
        return ok({
          hostDescriptor: {
            installationId: execHost === 'runtime:env-s' ? 'inst-server' : 'inst-mac'
          },
          machineName: execHost === 'runtime:env-s' ? 'Prod Server' : 'Local Mac'
        })
      }
      if (method === 'pairedServerAsks.servers') {
        return ok({ servers: execHost ? [] : [serverItem('env-s', 'key-server', true)] })
      }
      if (method === 'bots.roster') {
        return ok({ bots: [{ id: 'mac-bot', specialty: 'Devex helper' }] })
      }
      return methodNotFound()
    })

    mockState.allClients = [{ hostId: 'mac-1', client: desktopClient }]
    mockState.catalog = [{ id: 'mac-1', name: 'Local Mac', publicKeyB64: '' }]
    publishBots('mac-1', 'local', [makePhoneBot('mac-bot', 'Devex Helper')])

    const serverClient: RpcClient = {
      ...desktopClient,
      requestRoute: () => ({ client: desktopClient, intermediary: desktopClient }),
      sendRequest: (method, params, options) =>
        desktopClient.sendRequest(method, params, {
          ...options,
          envelope: { ...options?.envelope, executionHost: 'runtime:env-s' }
        })
    }
    const base = {
      enabled: true,
      client: serverClient,
      hostKey: hostBotsKey('mac-1', 'runtime:env-s'),
      pairedHostId: 'mac-1',
      executionHost: 'runtime:env-s' as const
    }
    const mounted = mountHook({ ...base, open: true })
    await flushMicrotasks()
    expect(mounted.value()).toEqual([
      expect.objectContaining({
        key: `${hostBotsKey('mac-1', 'local')}\0mac-bot`,
        id: 'mac-bot',
        name: 'Devex Helper',
        client: 'inst-mac',
        hostLabel: 'Local Mac',
        purpose: 'Devex helper'
      })
    ])
    const pairingCallsFirst = calls.filter((c) => c.method === 'pairedServerAsks.servers').length
    expect(pairingCallsFirst).toBe(1)

    mounted.update({ ...base, open: false })
    mounted.update({ ...base, open: true })
    await flushMicrotasks()
    expect(calls.filter((c) => c.method === 'pairedServerAsks.servers').length).toBe(
      pairingCallsFirst
    )
  })

  it('degrades cleanly to [] when an older host returns method_not_found for pairedServerAsks.servers', async () => {
    const { client: oldDesktop } = makeFakeClient((method) =>
      method === 'status.get'
        ? ok({ hostDescriptor: { installationId: 'inst-old-mac' }, machineName: 'Old Mac' })
        : methodNotFound()
    )
    mockState.allClients = [{ hostId: 'old-mac', client: oldDesktop }]
    publishBots('old-mac', 'local', [makePhoneBot('b1', 'Old Bot')])
    const mounted = mountHook({
      open: true,
      enabled: true,
      client: {
        ...oldDesktop,
        requestRoute: () => ({ client: oldDesktop, intermediary: oldDesktop })
      },
      hostKey: hostBotsKey('old-mac', 'runtime:env-s'),
      pairedHostId: 'old-mac',
      executionHost: 'runtime:env-s'
    })
    await flushMicrotasks()
    expect(mounted.value()).toEqual([])
  })

  it('matches directly paired servers on native via full SHA-256 base64url public key fingerprint and deduplicates by installation', async () => {
    const serverPubKeyB64 = btoa('0123456789abcdef0123456789abcdef')
    const expectedServerKey = fingerprintPublicKeyB64(serverPubKeyB64)
    expect(expectedServerKey).toBeTruthy()

    const { client: directServerClient } = makeFakeClient((method) => {
      if (method === 'status.get') {
        return ok({
          hostDescriptor: { installationId: 'inst-direct-srv' },
          machineName: 'Direct Srv'
        })
      }
      if (method === 'pairedServerAsks.servers') {
        return ok({ servers: [] })
      }
      return ok({ bots: [] })
    })

    const { client: macClient } = makeFakeClient((method) => {
      if (method === 'status.get') {
        return ok({ hostDescriptor: { installationId: 'inst-mac-a' }, machineName: 'Mac A' })
      }
      if (method === 'pairedServerAsks.servers') {
        return ok({ servers: [serverItem('env-srv', expectedServerKey, true)] })
      }
      if (method === 'bots.roster') {
        return ok({ bots: [] })
      }
      return methodNotFound()
    })

    // A second client reporting the same installationId as Mac A must be deduplicated.
    const { client: dupClient } = makeFakeClient((method) => {
      if (method === 'status.get') {
        return ok({ hostDescriptor: { installationId: 'inst-mac-a' }, machineName: 'Mac A Dup' })
      }
      if (method === 'pairedServerAsks.servers') {
        return ok({ servers: [serverItem('env-srv-2', expectedServerKey, true)] })
      }
      return ok({ bots: [] })
    })

    mockState.catalog = [
      { id: 'direct-srv', name: 'Direct Srv', publicKeyB64: serverPubKeyB64 },
      { id: 'mac-a', name: 'Mac A', publicKeyB64: '' },
      { id: 'mac-a-dup', name: 'Mac A Dup', publicKeyB64: '' }
    ]
    mockState.allClients = [
      { hostId: 'direct-srv', client: directServerClient },
      { hostId: 'mac-a', client: macClient },
      { hostId: 'mac-a-dup', client: dupClient }
    ]

    publishHostBots(hostBotsKey('mac-a', 'local'), {
      bots: [makePhoneBot('b-mac', 'Mac Bot')],
      hideBotCreated: false
    })
    publishHostBots(hostBotsKey('mac-a-dup', 'local'), {
      bots: [makePhoneBot('b-dup', 'Dup Bot')],
      hideBotCreated: false
    })

    const mounted = mountHook({
      open: true,
      enabled: true,
      client: directServerClient,
      hostKey: hostBotsKey('direct-srv', 'local'),
      pairedHostId: 'direct-srv'
    })
    await flushMicrotasks()

    expect(mounted.value().map((b) => [b.id, b.client, b.hostLabel])).toEqual([
      ['b-mac', 'inst-mac-a', 'Mac A']
    ])
  })

  it('does not negatively cache { ok: false } status.get or transient pairedServerAsks.servers failures', async () => {
    let phase = 0
    const timeoutErr: RpcResponse = {
      id: '1',
      ok: false,
      error: { code: 'timeout', message: 'timed out' }
    }
    const { client, calls } = makeFakeClient((method) => {
      if (method === 'status.get') {
        return phase === 0
          ? timeoutErr
          : ok({ hostDescriptor: { installationId: 'inst-mac' }, machineName: 'Local Mac' })
      }
      if (method === 'pairedServerAsks.servers') {
        return phase === 1 ? timeoutErr : ok({ servers: [serverItem('env-s', 'key-s', true)] })
      }
      return methodNotFound()
    })
    // Phase 0: status.get returns { ok: false } — must not cache poisoned null installationId.
    const r0 = await readHostPairing('mac\nlocal', client)
    expect(r0?.read.installationId).toBeNull()
    // Phase 1: servers times out — retries status.get (succeeds) and must not cache servers: [].
    phase = 1
    const r1 = await readHostPairing('mac\nlocal', client)
    expect(r1?.read).toEqual({ installationId: 'inst-mac', servers: [] })
    // Phase 2: both halves succeed — retries and caches for 60s.
    phase = 2
    const r2 = await readHostPairing('mac\nlocal', client)
    expect(r2?.read).toEqual({
      installationId: 'inst-mac',
      servers: [serverItem('env-s', 'key-s', true)]
    })
    const callsAfterCache = calls.length
    expect(await readHostPairing('mac\nlocal', client)).toBe(r2)
    expect(calls.length).toBe(callsAfterCache)
  })
})
