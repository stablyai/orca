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
import { phoneBotSchema } from './host-bots-operations'
import { botListSource, hostBotsKey } from './host-bots-read'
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
const GATES = {
  hostCapabilities: CAPS,
  desktopAppVersion: '1.0.0',
  compatVerdict: { kind: 'ok' as const },
  hostProtocolWindow: { protocolVersion: 1, minCompatibleMobileVersion: 1 },
  statusPending: false,
  statusReadable: true,
  floatingWorkspaceEnabled: false
}
const mkH = (hostId: `runtime:${string}`, label: string, on: boolean, inst = 'i-s') => ({
  hostId,
  label,
  installationId: inst,
  health: on ? ('available' as const) : ('disconnected' as const),
  relay: on ? ('ready' as const) : ('unavailable' as const)
})
const bot = (id: string, name: string) => phoneBotSchema.parse(makeTestBot({ id, name }))
const botsOk = (bots: ReturnType<typeof bot>[]) => ({
  bots,
  botsEnabled: true,
  hideBotCreatedWorkspaces: false
})
const flush = async (n = 6) => {
  for (let i = 0; i < n; i++) {
    await act(async () => new Promise<void>((r) => notifyManager.schedule(r)))
  }
}
const makeClient = (
  onReq: (
    req: FakeRpcClient['requests'][number],
    m: string,
    exec: string | undefined,
    id: string
  ) => void,
  opts: { getState?: () => 'connected' | 'disconnected'; getGeneration?: () => number } = {}
) => {
  const c = createFakeRpcClient({
    getState: opts.getState ?? (() => 'connected'),
    getLastConnectedAt: () => 1000,
    getGeneration: opts.getGeneration ?? (() => 1)
  })
  const base = c.sendRequest.bind(c)
  c.sendRequest = (m, p, o) => {
    const res = base(m, p, o)
    const exec =
      typeof o?.envelope?.executionHost === 'string' ? o.envelope.executionHost : undefined
    onReq(c.requests.at(-1)!, m, exec, `r-${c.requests.length}`)
    return res
  }
  return c
}

let renderer: ReactTestRenderer | undefined
function mountMentions(qc: QueryClient, pairedHostId: string, client: FakeRpcClient) {
  let latest: readonly MentionBot[] = []
  const Probe = ({ open, c }: { open: boolean; c: FakeRpcClient }) => {
    latest = useMobilePairedServerMentions({
      open,
      warmed: true,
      enabled: true,
      client: c,
      hostKey: hostBotsKey(pairedHostId),
      pairedHostId
    })
    return null
  }
  const tree = (open: boolean, c = client) =>
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(
        HostStatusGatesContext.Provider,
        { value: GATES },
        createElement(Probe, { open, c })
      )
    )
  act(() => {
    renderer = create(tree(true))
  })
  return {
    latest: () => latest,
    update: (open: boolean, c = client) => act(() => renderer?.update(tree(open, c)))
  }
}

afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = undefined
  st.clients = []
  st.catalog = []
  st.listeners.clear()
  vi.restoreAllMocks()
})

describe('useMobilePairedServerMentions', () => {
  it('handles desktop relay disconnect/reconnect while open and validates remote listing sources', async () => {
    let macState: 'connected' | 'disconnected' = 'connected'
    let macGen = 1
    let hosts = [mkH('runtime:srv-1', 'Cloud', true, 'i-1')]
    const mac = makeClient(
      (req, m, exec, id) => {
        const res =
          {
            [MOBILE_RELAY_HOSTS_LIST_METHOD]: { hosts },
            'status.get': {
              capabilities: CAPS,
              hostDescriptor: { installationId: exec ? 'i-1' : 'i-mac' },
              machineName: 'Mac'
            },
            'bots.list': botsOk([
              bot(
                exec === 'runtime:srv-2' ? 'b-2' : 'b-1',
                exec === 'runtime:srv-2' ? 'Two' : 'One'
              )
            ]),
            'bots.roster': { bots: [{ id: 'b-1', specialty: 'Triages' }] }
          }[m] ?? {}
        req.resolve(rpcSuccess(id, res))
      },
      { getState: () => macState, getGeneration: () => macGen }
    )
    st.clients = [{ hostId: 'mac', client: mac }]
    const m = mountMentions(new QueryClient(), 'mac', mac)
    await flush(10)
    const rows = () => m.latest().map((b) => [b.id, b.server, !!b.hostOffline])
    expect(rows()).toEqual([['b-1', 'srv-1', false]])

    const beforeDrop = mac.requests.length
    macState = 'disconnected'
    act(() => mac.pushState('disconnected'))
    await flush()
    expect(mac.requests.length).toBe(beforeDrop)
    expect(rows()).toEqual([['b-1', 'srv-1', true]])

    hosts = [mkH('runtime:srv-1', 'Cloud', true, 'i-1'), mkH('runtime:srv-2', 'Lab', true, 'i-2')]
    macGen = 2
    macState = 'connected'
    act(() => mac.pushState('connected'))
    await flush(10)
    expect(rows()).toEqual([
      ['b-1', 'srv-1', false],
      ['b-2', 'srv-2', false]
    ])

    const macB = makeClient((req, method, _exec, id) => {
      req.resolve(
        rpcSuccess(
          id,
          {
            [MOBILE_RELAY_HOSTS_LIST_METHOD]: {
              hosts: [mkH('runtime:srv-1', 'Cloud', true, 'i-1')]
            },
            'status.get': { capabilities: CAPS, hostDescriptor: { installationId: 'i-mac-b' } },
            'bots.list': botsOk([bot('b-new', 'Fresh')]),
            'bots.roster': { bots: [] }
          }[method] ?? {}
        )
      )
    })
    expect(botListSource(macB)).not.toBe(botListSource(mac))
    st.clients = [{ hostId: 'mac', client: macB }]
    m.update(true, macB)
    await flush(10)
    expect(rows()).toEqual([['b-new', 'srv-1', false]])
  })

  it('attempts a failing peer once during staggered healthy completions and retries on recovery', async () => {
    const hosts = Array.from({ length: 6 }, (_, i) =>
      mkH(`runtime:srv-${i}`, `S${i}`, true, `i-${i}`)
    )
    let failZero = true
    let zeroListCalls = 0
    const pending: (() => void)[] = []
    const c = makeClient((req, method, exec, id) => {
      if (method === MOBILE_RELAY_HOSTS_LIST_METHOD) {
        req.resolve(rpcSuccess(id, { hosts }))
      } else if (method === 'status.get') {
        req.resolve(
          rpcSuccess(id, {
            capabilities: CAPS,
            hostDescriptor: { installationId: exec ?? 'i-mac' }
          })
        )
      } else if (method === 'bots.list' && exec === 'runtime:srv-0') {
        zeroListCalls += 1
        req.resolve(
          failZero
            ? { id, ok: false, error: { code: 'timeout', message: 'timeout' } }
            : rpcSuccess(id, botsOk([bot('b-0', 'Zero')]))
        )
      } else if (method === 'bots.list') {
        pending.push(() => req.resolve(rpcSuccess(id, botsOk([bot(`b-${exec}`, `Bot ${exec}`)]))))
      } else {
        req.resolve(rpcSuccess(id, { bots: [] }))
      }
    })
    const m = mountMentions(new QueryClient(), 'fail-mac', c)
    await flush(6)
    while (pending.length) {
      act(() => pending.shift()!())
      await flush(6)
    }
    expect(zeroListCalls).toBe(1)
    expect(m.latest()).toHaveLength(5)

    failZero = false
    m.update(false)
    await flush(2)
    m.update(true)
    await flush(10)
    expect(zeroListCalls).toBe(2)
    expect(m.latest().some((b) => b.id === 'b-0')).toBe(true)
  })

  it('bounds peak concurrency <= 4 across cold pairing + list reads and stops queued work on close', async () => {
    const hosts = Array.from({ length: 6 }, (_, i) =>
      mkH(`runtime:c-${i}`, `C${i}`, true, `ic-${i}`)
    )
    const held: { resolve: () => void }[] = []
    const activeHosts = new Set<string>()
    let peakHosts = 0
    const track = (host: string, done: () => void) => {
      activeHosts.add(host)
      peakHosts = Math.max(peakHosts, activeHosts.size)
      held.push({ resolve: () => (activeHosts.delete(host), done()) })
    }
    const mkClient = (hostId: string) =>
      makeClient((req, method, exec, id) => {
        const key = `${hostId}:${exec ?? 'local'}`
        if (method === MOBILE_RELAY_HOSTS_LIST_METHOD) {
          req.resolve(rpcSuccess(id, { hosts }))
        } else if (method === 'pairedServerAsks.servers') {
          track(`p:${key}`, () => req.resolve(rpcSuccess(id, { servers: [] })))
        } else if (method === 'status.get') {
          req.resolve(
            rpcSuccess(id, {
              capabilities: CAPS,
              hostDescriptor: { installationId: `inst-${key}` }
            })
          )
        } else if (method === 'bots.list') {
          track(`l:${key}`, () => req.resolve(rpcSuccess(id, botsOk([]))))
        } else {
          req.resolve(rpcSuccess(id, { bots: [] }))
        }
      })
    const primary = mkClient('p0')
    st.clients = [
      { hostId: 'p0', client: primary },
      ...Array.from({ length: 5 }, (_, i) => ({
        hostId: `p${i + 1}`,
        client: mkClient(`p${i + 1}`)
      }))
    ]
    st.catalog = st.clients.map(({ hostId }) => ({ id: hostId, name: hostId, publicKeyB64: '' }))
    const m = mountMentions(new QueryClient(), 'p0', primary)
    await flush(6)
    expect(peakHosts).toBeGreaterThan(0)
    expect(peakHosts).toBeLessThanOrEqual(4)
    const countBeforeClose = held.length
    m.update(false)
    while (held.length) {
      act(() => held.shift()!.resolve())
      await flush(2)
    }
    expect(peakHosts).toBeLessThanOrEqual(4)
    expect(countBeforeClose).toBeLessThanOrEqual(4)
  })
})
