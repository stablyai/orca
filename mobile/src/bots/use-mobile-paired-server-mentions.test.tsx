import { createElement } from 'react'
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import { makeTestBot } from '../../../src/shared/bots/bot.test-fixture'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { MOBILE_RELAY_HOSTS_LIST_METHOD } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { HostStatusGatesContext } from '../components/host-connection/host-protocol-gates-context'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { hostQueryOptions } from '../query/host-query'
import { publishHostBots } from './host-bot-store'
import { phoneBotSchema } from './host-bots-operations'
import { hostBotsKey } from './host-bots-read'
import {
  buildPairingTargets,
  buildRelayedServerTargets,
  fingerprintPublicKeyB64,
  pairedServerHostQuery,
  resolveMobileCrossHostSources
} from './paired-server-host-query'
import { useMobilePairedServerMentions } from './use-mobile-paired-server-mentions'
import type { MentionBot } from '../session/native-chat/composer/menus/use-mobile-native-chat-mention-bots'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('../i18n/use-mobile-translation', () => {
  const t = (_k: string, fb: string) => fb
  return { useMobileTranslation: () => t }
})
const st = vi.hoisted(() => {
  const clients: { hostId: string; client: FakeRpcClient }[] = []
  const catalog: { id: string; name: string; publicKeyB64: string; personalName?: string }[] = []
  return { clients, catalog, listeners: new Set<() => void>() }
})
vi.mock('../host-catalog/host-store', () => ({ loadHostCatalog: vi.fn(async () => st.catalog) }))
const rpc = {
  getAllClients: () => st.clients,
  subscribeAllHosts: (l: () => void) => (st.listeners.add(l), () => st.listeners.delete(l))
}
vi.mock('../transport/connection/rpc-client-context-contract', () => ({
  useOptionalRpcClientContext: () => rpc
}))

const CAPS = [BOTS_MOBILE_RUNTIME_CAPABILITY, MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY]
const srv = (id: string, key: string | null) => ({
  environmentId: id,
  serverName: id,
  serverKey: key,
  access: 'allowed' as const,
  supported: true
})
const flush = async () => {
  for (let i = 0; i < 6; i++) {
    await act(async () => new Promise<void>((r) => notifyManager.schedule(r)))
  }
}
const wire = (
  fn: (m: string, exec?: string) => unknown,
  getState: () => 'connected' | 'disconnected' = () => 'connected'
) => {
  const c = createFakeRpcClient({
    getState,
    getLastConnectedAt: () => 1000,
    getGeneration: () => 1
  })
  const base = c.sendRequest.bind(c)
  c.sendRequest = (m, p, o) => {
    const res = base(m, p, o)
    const exec =
      typeof o?.envelope?.executionHost === 'string' ? o.envelope.executionHost : undefined
    const v = fn(m, exec)
    const id = `r-${c.requests.length}`
    const msg =
      typeof v === 'string'
        ? { id, ok: false as const, error: { code: v, message: v } }
        : rpcSuccess(id, v)
    c.requests.at(-1)?.resolve(msg)
    return res
  }
  return c
}

let renderer: ReactTestRenderer | undefined
afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = undefined
  st.clients = []
  st.catalog = []
  st.listeners.clear()
  vi.restoreAllMocks()
})

describe('useMobilePairedServerMentions', () => {
  it('supports paired-client offline read-through, offline dimming, SHA-256 dedup, and partial-failure retry', async () => {
    let macState: 'connected' | 'disconnected' = 'connected'
    const mkH = (hostId: `runtime:${string}`, label: string, on: boolean) => ({
      hostId,
      label,
      installationId: on ? 'i-s' : 'i2',
      health: on ? ('available' as const) : ('disconnected' as const),
      relay: on ? ('ready' as const) : ('unavailable' as const)
    })
    const hosts = [mkH('runtime:env-s', 'Cloud', true), mkH('runtime:srv-off', 'Backup', false)]
    const mac = wire(
      (m, exec) =>
        ({
          [MOBILE_RELAY_HOSTS_LIST_METHOD]: { hosts },
          'status.get': {
            capabilities: CAPS,
            hostDescriptor: { installationId: exec ? 'i-s' : 'i-mac' },
            machineName: 'Mac'
          },
          'pairedServerAsks.servers': { servers: exec ? [] : [srv('env-s', 'key-s')] },
          'bots.roster': { bots: [{ id: 'b-mac', specialty: 'Triages' }] }
        })[m] ?? {},
      () => macState
    )
    expect(buildRelayedServerTargets('mac', mac, hosts).map((t) => [t.server, t.offline])).toEqual([
      ['env-s', false],
      ['srv-off', true]
    ])

    const view = wire((m) =>
      m === 'status.get' ? { hostDescriptor: { installationId: 'i-s' } } : { servers: [] }
    )
    view.requestRoute = () => ({ client: view, intermediary: mac })
    st.clients = [{ hostId: 'mac', client: mac }]
    st.catalog = [{ id: 'mac', name: 'Mac', publicKeyB64: '', personalName: 'Work Mac' }]
    const macBot = phoneBotSchema.parse(makeTestBot({ id: 'b-mac', name: 'Triage' }))
    publishHostBots(hostBotsKey('mac'), { bots: [macBot], hideBotCreated: false })

    let latest: readonly MentionBot[] = []
    const gates = {
      hostCapabilities: CAPS,
      desktopAppVersion: '1.0.0',
      compatVerdict: { kind: 'ok' as const },
      hostProtocolWindow: { protocolVersion: 1, minCompatibleMobileVersion: 1 },
      statusPending: false,
      statusReadable: true,
      floatingWorkspaceEnabled: false
    }
    const Probe = () => {
      latest = useMobilePairedServerMentions({
        open: true,
        warmed: true,
        enabled: true,
        client: view,
        hostKey: hostBotsKey('mac', 'runtime:env-s'),
        pairedHostId: 'mac',
        executionHost: 'runtime:env-s'
      })
      return null
    }
    act(() => {
      renderer = create(
        createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          createElement(HostStatusGatesContext.Provider, { value: gates }, createElement(Probe))
        )
      )
    })
    await flush()
    const row = () => latest.map((b) => [b.id, b.client, b.hostLabel, !!b.hostOffline, b.purpose])
    expect(row()).toEqual([['b-mac', 'i-mac', 'Work Mac', false, 'Triages']])
    const calls = mac.requests.length
    macState = 'disconnected'
    act(() => st.listeners.forEach((l) => l()))
    await flush()
    expect(mac.requests.length).toBe(calls)
    expect(row()).toEqual([['b-mac', 'i-mac', 'Work Mac', true, 'Triages']])

    const pk = btoa('0123456789abcdef0123456789abcdef')
    const key = fingerprintPublicKeyB64(pk)
    const c = createFakeRpcClient()
    const e = (id: string, name: string, publicKeyB64 = '') =>
      [
        id,
        {
          id,
          name,
          endpoint: '',
          publicKeyB64,
          lastConnected: 1,
          credentialStatus: 'ready' as const,
          profile: null
        }
      ] as const
    const cat = new Map([e('srv', 'Direct', pk), e('a', 'Mac A'), e('d', 'Dup')])
    const tg = buildPairingTargets(
      'srv',
      c,
      [],
      [
        { hostId: 'a', client: c },
        { hostId: 'd', client: c }
      ],
      cat
    )
    const sn = (id: string, machineName: string) => ({
      read: { installationId: 'i-mac', servers: [srv(id, key)] },
      machineName,
      complete: true
    })
    const snaps = new Map([
      [hostBotsKey('a'), sn('e1', 'Mac A')],
      [hostBotsKey('d'), sn('e2', 'Dup')]
    ])
    const out = resolveMobileCrossHostSources({
      hostKey: hostBotsKey('srv'),
      pairedHostId: 'srv',
      activeEnvId: null,
      activeInstallId: 'i-srv',
      serverTargets: [],
      pairingTargets: tg,
      snapshots: snaps,
      catalogById: cat
    })
    expect(out.map((s) => [s.hostKey, s.client, s.hostLabel])).toEqual([
      [hostBotsKey('a'), 'i-mac', 'Mac A']
    ])

    let ph = 0
    const flaky = wire((m) =>
      m === 'status.get'
        ? ph
          ? { hostDescriptor: { installationId: 'i-mac' }, machineName: 'Mac' }
          : 'timeout'
        : m === 'pairedServerAsks.servers'
          ? ph < 2
            ? ph
              ? 'timeout'
              : 'method_not_found'
            : { servers: [srv('env-s', 'key-s')] }
          : 'method_not_found'
    )
    const qc = new QueryClient()
    const opt = () => hostQueryOptions(pairedServerHostQuery, flaky, 'p', { exec: 'local' }, {})
    const p0 = (await qc.fetchQuery(opt())).complete
    ph = 1
    const p1 = (await qc.fetchQuery(opt())).complete
    ph = 2
    const r2 = await qc.fetchQuery(opt())
    const after = flaky.requests.length
    expect([p0, p1, r2.complete, flaky.requests.length]).toEqual([false, false, true, after])
    expect(await qc.fetchQuery(opt())).toEqual(r2)
    expect(flaky.requests.length).toBe(after)
  })
})
