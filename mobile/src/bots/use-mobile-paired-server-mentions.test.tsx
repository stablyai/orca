import { createElement, type ContextType } from 'react'
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import { makeTestBot } from '../../../src/shared/bots/bot.test-fixture'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import {
  MOBILE_RELAY_HOSTS_LIST_METHOD as RELAY,
  type MobileRelayHost
} from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { HostStatusGatesContext } from '../components/host-connection/host-protocol-gates-context'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { ReadCrossedReconnectError } from '../query/host-query-errors'
import { scopeRpcClientToExecutionHost as scopeExec } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../worktree/execution-hosts/relay-hosts-feed'
import { phoneBotSchema } from './host-bots-operations'
import { hostBotsKey } from './host-bots-read'
import { pairedServerHostQuery } from './paired-server-host-query'
import { useMobilePairedServerMentions } from './use-mobile-paired-server-mentions'
import type { MentionBot } from '../session/native-chat/composer/menus/use-mobile-native-chat-mention-bots'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('../i18n/use-mobile-translation', () => {
  const t = (_k: string, fb: string) => fb
  return { useMobileTranslation: () => t }
})
const st = vi.hoisted(() => {
  const clients: { hostId: string; client: FakeRpcClient }[] = []
  const catalog: { id: string; name: string; publicKeyB64: string }[] = []
  return { clients, catalog }
})
vi.mock('../host-catalog/host-store', () => ({ loadHostCatalog: vi.fn(async () => st.catalog) }))
vi.mock('../transport/connection/rpc-client-context-contract', () => ({
  useOptionalRpcClientContext: () => ({ getAllClients: () => st.clients })
}))

const CAPS = [BOTS_MOBILE_RUNTIME_CAPABILITY, MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY]
const GATES: ContextType<typeof HostStatusGatesContext> = {
  hostCapabilities: CAPS,
  desktopAppVersion: '1.0.0',
  compatVerdict: { kind: 'ok' },
  hostProtocolWindow: { protocolVersion: 1, minCompatibleMobileVersion: 1 },
  statusPending: false,
  statusReadable: true,
  floatingWorkspaceEnabled: false,
  hostInstallationId: 'im'
}
const mkH = (h: `runtime:${string}`, i: string): MobileRelayHost => ({
  hostId: h,
  label: h,
  installationId: i,
  health: 'available',
  relay: 'ready'
})
const bot = (id: string, name: string) => phoneBotSchema.parse(makeTestBot({ id, name }))
const flush = async (n = 6) => {
  for (let i = 0; i < n; i++) {
    await act(async () => new Promise<void>((r) => notifyManager.schedule(r)))
  }
}
type Req = FakeRpcClient['requests'][number]
type Spec = {
  hosts?: readonly MobileRelayHost[]
  inst?: string
  bots?: ReturnType<typeof bot>[]
  roster?: { id: string; specialty: string }[]
  servers?: unknown[]
}
const toRes = (m: string, s: Spec) =>
  ({
    [RELAY]: { hosts: s.hosts ?? [] },
    'status.get': {
      capabilities: CAPS,
      hostDescriptor: { installationId: s.inst ?? 'im' },
      machineName: s.inst ?? 'Mac'
    },
    'bots.list': { bots: s.bots ?? [], botsEnabled: true, hideBotCreatedWorkspaces: false },
    'bots.roster': { bots: s.roster ?? [] },
    'pairedServerAsks.servers': { servers: s.servers ?? [] }
  })[m] ?? {}
const mkClient = (
  fn: (m: string, e: string | undefined, req: Req, id: string) => Spec | null,
  getState: () => 'connected' | 'disconnected' = () => 'connected',
  getGeneration: () => number = () => 1
) => {
  const c = createFakeRpcClient({ getState, getLastConnectedAt: () => 1000, getGeneration })
  const base = c.sendRequest.bind(c)
  c.sendRequest = (m, p, opt) => {
    const res = base(m, p, opt)
    const e =
      typeof opt?.envelope?.executionHost === 'string' ? opt.envelope.executionHost : undefined
    const id = `r-${c.requests.length}`
    const req = c.requests.at(-1)!
    const s = fn(m, e, req, id)
    if (s) {
      req.resolve(rpcSuccess(id, toRes(m, s)))
    }
    return res
  }
  return c
}

const QP = QueryClientProvider
const GP = HostStatusGatesContext.Provider
const QR = { live: false, previousFromStore: false, hostId: 'mac' }
let rr: ReactTestRenderer | undefined
function mount(pid: string, client: FakeRpcClient, exec?: ExecutionHostId) {
  const qc = new QueryClient()
  let latest: readonly MentionBot[] = []
  const Probe = ({ open, c }: { open: boolean; c: FakeRpcClient }) => {
    latest = useMobilePairedServerMentions({
      open,
      warmed: true,
      enabled: true,
      client: exec ? scopeExec(c, exec) : c,
      hostKey: hostBotsKey(pid, exec),
      pairedHostId: pid,
      executionHost: exec
    })
    return null
  }
  const tree = (open: boolean, c = client) =>
    createElement(
      QP,
      { client: qc },
      createElement(GP, { value: GATES }, createElement(Probe, { open, c }))
    )
  act(() => {
    rr = create(tree(true))
  })
  return {
    latest: () => latest,
    update: (open: boolean, c = client) => act(() => rr?.update(tree(open, c)))
  }
}
afterEach(async () => {
  await act(async () => rr?.unmount())
  rr = undefined
  st.clients.length = st.catalog.length = 0
  vi.restoreAllMocks()
})

describe('useMobilePairedServerMentions', () => {
  it('keeps rows offline on failed reconnect and refreshes replaced relay installations + rosters', async () => {
    let state: 'connected' | 'disconnected' = 'connected'
    let gen = 1
    let hold = false
    let v1 = true
    let holdRelay: (() => void) | null = null
    let hosts = [mkH('runtime:s1', 'i1')]
    const mac = mkClient(
      (m, e, req, id) => {
        if (m === RELAY && hold) {
          holdRelay = () => req.resolve({ id, ok: false, error: { code: 'timeout', message: 't' } })
          return null
        }
        const b = v1 ? bot('b1', 'One') : bot('b2', 'Two')
        return {
          hosts,
          inst: e ? (v1 ? 'i1' : 'i2') : 'im',
          bots: [b],
          roster: [{ id: b.id, specialty: v1 ? 'Old' : 'New' }]
        }
      },
      () => state,
      () => gen
    )
    st.clients = [{ hostId: 'mac', client: mac }]
    const m = mount('mac', mac)
    await flush(10)
    const rows = () => m.latest().map((b) => [b.id, b.server, !!b.hostOffline, b.purpose])
    expect(rows()).toEqual([['b1', 's1', false, 'Old']])
    const push = async (s: 'connected' | 'disconnected', n = 6) => {
      state = s
      act(() => mac.pushState(s))
      await flush(n)
    }
    const n0 = mac.requests.length
    await push('disconnected')
    expect([mac.requests.length, rows()]).toEqual([n0, [['b1', 's1', true, 'Old']]])
    hold = true
    gen = 2
    await push('connected')
    const pend = rows()
    act(() => holdRelay?.())
    await flush()
    expect([pend, rows()]).toEqual([[['b1', 's1', true, 'Old']], [['b1', 's1', true, 'Old']]])
    hold = false
    v1 = false
    hosts = [mkH('runtime:s1', 'i2')]
    gen = 3
    await push('connected', 12)
    expect(rows()).toEqual([['b2', 's1', false, 'New']])
  })

  it('never assigns an old client token after reverse client replacement with fresh cache and in-flight old read', async () => {
    const srv = {
      environmentId: 'cloud',
      serverName: 'C',
      serverKey: 'k-c',
      access: 'allowed',
      supported: true
    }
    const holdNew: (() => void)[] = []
    let holdOld: (() => void) | null = null
    let oldCalls = 0
    const mkMac = (inst: string, name: string, mode: 'old' | 'new') =>
      mkClient((m, e, req, id) => {
        if (m === 'pairedServerAsks.servers') {
          const done = () => req.resolve(rpcSuccess(id, { servers: [srv] }))
          if (mode === 'old' && !e && ++oldCalls > 1) {
            holdOld = done
            return null
          }
          if (mode === 'new') {
            holdNew.push(done)
            return null
          }
        }
        return {
          hosts: [mkH('runtime:cloud', 'ic')],
          inst: e ? 'ic' : inst,
          bots: [bot('shared', name)],
          servers: [srv]
        }
      })
    const mac1 = mkMac('old-inst', 'Old', 'old')
    st.clients = [{ hostId: 'mac', client: mac1 }]
    st.catalog = [{ id: 'mac', name: 'Mac', publicKeyB64: '' }]
    const m = mount('mac', mac1, 'runtime:cloud')
    await flush(12)
    const picks = () => m.latest().map((b) => [b.id, b.name, b.client])
    expect(picks()).toEqual([['shared', 'Old', 'old-inst']])
    void pairedServerHostQuery.fetch(mac1, { exec: 'local' }, {}, undefined, QR)
    await flush(3)
    const mac2 = mkMac('new-inst', 'New', 'new')
    st.clients = [{ hostId: 'mac', client: mac2 }]
    m.update(true, mac2)
    await flush(8)
    act(() => holdOld?.())
    await flush(4)
    expect(m.latest()).toEqual([])
    act(() => holdNew.forEach((fn) => fn()))
    await flush(10)
    expect(picks()).toEqual([['shared', 'New', 'new-inst']])
  })

  it('caps simultaneous RPCs <= 4 across held methods (K=5, K=50), retries failed peers once, and indexes relay epochs O(1)', async () => {
    for (const k of [5, 50]) {
      const hosts = Array.from({ length: k }, (_, i) => mkH(`runtime:c-${i}`, `ic-${i}`))
      const held: (() => void)[] = []
      let [active, peak, fail0, zCalls] = [0, 0, k === 5, 0]
      const mkPeer = (hid: string) =>
        mkClient((m, e, req, id) => {
          const spec: Spec = {
            hosts,
            inst: e ? `ic-${e.slice(10)}` : `i-${hid}`,
            bots: e ? [bot(`b-${e}`, `B${e}`)] : []
          }
          if (m === RELAY || m === 'bots.roster') {
            return spec
          }
          if (m === 'bots.list' && e === 'runtime:c-0' && hid === 'p0-5' && ++zCalls && fail0) {
            req.resolve({ id, ok: false, error: { code: 'timeout', message: 't' } })
            return null
          }
          peak = Math.max(peak, ++active)
          held.push(() => (--active, req.resolve(rpcSuccess(id, toRes(m, spec)))))
          return null
        })
      st.clients = Array.from({ length: k + 1 }, (_, i) => ({
        hostId: `p${i}-${k}`,
        client: mkPeer(`p${i}-${k}`)
      }))
      st.catalog = st.clients.map(({ hostId }) => ({ id: hostId, name: hostId, publicKeyB64: '' }))
      const m = mount(`p0-${k}`, st.clients[0]!.client)
      await flush(4)
      expect(peak > 0 && peak <= 4).toBe(true)
      const drain = async () => {
        for (let s = 0; held.length && s < k * 12; s++) {
          act(() => held.shift()!())
          await flush(2)
        }
      }
      await drain()
      expect(peak).toBeLessThanOrEqual(4)
      if (k === 5) {
        expect([zCalls, m.latest().length]).toEqual([1, 4])
        fail0 = false
        m.update(false)
        await flush(2)
        m.update(true)
        await flush(4)
        await drain()
        expect([zCalls, m.latest().length, peak <= 4]).toEqual([2, 5, true])
      }
      await act(async () => rr?.unmount())
      rr = undefined
    }
    let visits = 0
    const raw = Array.from({ length: 50 }, (_, i) => mkH(`runtime:e-${i}`, `ie-${i}`))
    let cur: readonly MobileRelayHost[] = new Proxy(raw, {
      get: (t, p, r) => (typeof p === 'string' && /^\d+$/.test(p) && visits++, Reflect.get(t, p, r))
    })
    const holdMid: (() => void)[] = []
    const base = mkClient((m, e, req, id) =>
      m === 'status.get' && e === 'runtime:e-49'
        ? (holdMid.push(() => req.resolve(rpcSuccess(id, toRes(m, { inst: 'ie-49' })))), null)
        : { hosts: cur, inst: `ie-${e?.slice(10)}` }
    )
    const feed = relayHostsFeed(base)
    await feed.read()
    visits = 0
    const go = (i: number) => {
      const exec = `runtime:e-${i}` as const
      return pairedServerHostQuery.fetch(scopeExec(base, exec), { exec }, {}, undefined, QR)
    }
    for (let i = 0; i < 49; i++) {
      await go(i)
    }
    expect(visits).toBeLessThanOrEqual(60)
    const chg = go(49)
    cur = raw.map((h) => (h.hostId === 'runtime:e-49' ? { ...h, installationId: 'ie-49-v2' } : h))
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5_000)
    await feed.read()
    holdMid.forEach((fn) => fn())
    await expect(chg).rejects.toBeInstanceOf(ReadCrossedReconnectError)
  })
})
