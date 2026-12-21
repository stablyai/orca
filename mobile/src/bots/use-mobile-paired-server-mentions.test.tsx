import { createElement, type ContextType } from 'react'
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import { makeTestBot } from '../../../src/shared/bots/bot.test-fixture'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import * as relay from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { HostStatusGatesContext } from '../components/host-connection/host-protocol-gates-context'
import * as fakes from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { ReadCrossedReconnectError } from '../query/host-query-errors'
import { scopeRpcClientToExecutionHost as scopeExec } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../worktree/execution-hosts/relay-hosts-feed'
import { phoneBotSchema } from './host-bots-operations'
import { hostBotsKey } from './host-bots-read'
import { pairedServerHostQuery } from './paired-server-host-query'
import { useMobilePairedServerMentions } from './use-mobile-paired-server-mentions'
import type { MentionBot } from '../session/native-chat/composer/menus/use-mobile-native-chat-mention-bots'

const st = vi.hoisted(() => {
  const clients: { hostId: string; client: fakes.FakeRpcClient }[] = []
  const catalog: { id: string; name: string; publicKeyB64: string }[] = []
  return { clients, catalog, t: (_k: string, fb: string) => fb }
})
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('../i18n/use-mobile-translation', () => ({ useMobileTranslation: () => st.t }))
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
const mkH = (h: `runtime:${string}`, i: string): relay.MobileRelayHost => ({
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
const step = async (fn: () => void, n = 4) => (act(fn), await flush(n))
type Req = fakes.FakeRpcClient['requests'][number]
type Spec = {
  hosts?: readonly relay.MobileRelayHost[]
  inst?: string
  bots?: ReturnType<typeof bot>[]
  roster?: { id: string; specialty: string }[]
  servers?: unknown[]
}
const err = (r: Req, id: string) =>
  r.resolve({ id, ok: false, error: { code: 'timeout', message: 't' } })
const toRes = (m: string, s: Spec) =>
  ({
    [relay.MOBILE_RELAY_HOSTS_LIST_METHOD]: { hosts: s.hosts ?? [] },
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
  getGeneration = () => 1
) => {
  const c = fakes.createFakeRpcClient({ getState, getLastConnectedAt: () => 1000, getGeneration })
  const base = c.sendRequest.bind(c)
  c.sendRequest = (m, p, opt) => {
    const res = base(m, p, opt)
    const e = opt?.envelope?.executionHost
    const [id, req] = [`r-${c.requests.length}`, c.requests.at(-1)!]
    const s = fn(m, typeof e === 'string' ? e : undefined, req, id)
    if (s) {
      req.resolve(fakes.rpcSuccess(id, toRes(m, s)))
    }
    return res
  }
  return c
}
const QR = { live: false, previousFromStore: false, hostId: 'mac' }
let rr: ReactTestRenderer | undefined
function mount(pid: string, client: fakes.FakeRpcClient, exec?: ExecutionHostId) {
  const qc = new QueryClient()
  let latest: readonly MentionBot[] = []
  const hk = hostBotsKey(pid, exec)
  const Probe = ({ open, c }: { open: boolean; c: fakes.FakeRpcClient }) => (
    (latest = useMobilePairedServerMentions({
      open,
      warmed: true,
      enabled: true,
      client: exec ? scopeExec(c, exec) : c,
      hostKey: hk,
      pairedHostId: pid,
      executionHost: exec
    })),
    null
  )
  const [QP, GP, h] = [QueryClientProvider, HostStatusGatesContext.Provider, createElement]
  const tree = (open: boolean, c = client) =>
    h(QP, { client: qc }, h(GP, { value: GATES }, h(Probe, { open, c })))
  act(() => void (rr = create(tree(true))))
  const update = (open: boolean, c = client) => act(() => rr?.update(tree(open, c)))
  const reopen = async (n = 6) => (update(false), await flush(2), update(true), await flush(n))
  return { latest: () => latest, update, reopen }
}
const unmount = () => act(async () => rr?.unmount())
afterEach(async () => {
  await unmount()
  ;[rr, st.clients.length, st.catalog.length] = [undefined, 0, 0]
  vi.restoreAllMocks()
})

it('keeps rows offline on failed reconnect and refreshes replaced or same-install reconnects', async () => {
  let state: 'connected' | 'disconnected' = 'connected'
  let [gen, hold, inst, curBot, spec] = [1, false, 'i1', bot('b1', 'One'), 'Old']
  let holdRelay: (() => void) | null = null
  let hosts = [mkH('runtime:s1', 'i1')]
  const mac = mkClient(
    (m, e, req, id) =>
      m === relay.MOBILE_RELAY_HOSTS_LIST_METHOD && hold
        ? ((holdRelay = () => err(req, id)), null)
        : {
            hosts,
            inst: e ? inst : 'im',
            bots: [curBot],
            roster: [{ id: curBot.id, specialty: spec }]
          },
    () => state,
    () => gen
  )
  st.clients = [{ hostId: 'mac', client: mac }]
  let m = mount('mac', mac)
  await flush(10)
  const rows = () => m.latest().map((b) => [b.id, b.server, !!b.hostOffline, b.purpose])
  const push = (s: 'connected' | 'disconnected', n = 6) => (
    (state = s),
    step(() => mac.pushState(s), n)
  )
  expect(rows()).toEqual([['b1', 's1', false, 'Old']])
  const n0 = mac.requests.length
  await push('disconnected')
  const off = [['b1', 's1', true, 'Old']]
  expect([mac.requests.length, rows()]).toEqual([n0, off])
  ;[hold, gen] = [true, 2]
  await push('connected')
  const pend = rows()
  await step(() => holdRelay?.(), 6)
  expect([pend, rows()]).toEqual([off, off])
  ;[hold, inst, curBot, spec, gen] = [false, 'i2', bot('b2', 'Two'), 'New', 3]
  hosts = [mkH('runtime:s1', 'i2')]
  await push('connected', 12)
  expect(rows()).toEqual([['b2', 's1', false, 'New']])
  const lists = () => mac.requests.filter((r) => r.method === 'bots.list').length
  const before = lists()
  await push('disconnected')
  expect(rows()).toEqual([['b2', 's1', true, 'New']])
  ;[curBot, gen] = [bot('b3', 'Three'), 4]
  await push('connected', 12)
  expect([lists() - before, rows()]).toEqual([1, [['b3', 's1', false, undefined]]])
  const remount = async (n = 10) => (await unmount(), (m = mount('mac', mac)), await flush(n), m)
  await m.reopen()
  expect([(await remount()).latest()[0]?.id, lists() - before]).toEqual(['b3', 1])
  await unmount()
  ;[curBot, gen] = [bot('b4', 'Four'), 5]
  ;(['disconnected', 'connected'] as const).forEach((s) => mac.pushState(s))
  expect([(await remount(12)).latest()[0]?.id, lists() - before]).toEqual(['b4', 2])
})
it('never assigns an old client token after reverse client replacement with fresh cache and in-flight old read', async () => {
  const srv = { environmentId: 'cloud', serverName: 'C', serverKey: 'k-c', access: 'allowed' }
  const servers = [{ ...srv, supported: true }]
  const hosts = [mkH('runtime:cloud', 'ic')]
  const holdNew: (() => void)[] = []
  let holdOld: (() => void) | null = null
  let oldCalls = 0
  const mkMac = (inst: string, name: string, mode: 'old' | 'new') =>
    mkClient((m, e, req, id) => {
      if (m === 'pairedServerAsks.servers') {
        const done = () => req.resolve(fakes.rpcSuccess(id, { servers }))
        if (mode === 'old' && !e && ++oldCalls > 1) {
          return ((holdOld = done), null)
        }
        if (mode === 'new') {
          return (holdNew.push(done), null)
        }
      }
      return { hosts, inst: e ? 'ic' : inst, bots: [bot('shared', name)], servers }
    })
  const [a, b] = [mkMac('old-inst', 'Old', 'old'), mkMac('new-inst', 'New', 'new')]
  st.clients = [{ hostId: 'mac', client: a }]
  st.catalog = [{ id: 'mac', name: 'Mac', publicKeyB64: '' }]
  const m = mount('mac', a, 'runtime:cloud')
  await flush(12)
  const picks = () => m.latest().map((x) => [x.id, x.name, x.client])
  expect(picks()).toEqual([['shared', 'Old', 'old-inst']])
  void pairedServerHostQuery.fetch(a, { exec: 'local' }, {}, undefined, QR)
  await flush(3)
  st.clients = [{ hostId: 'mac', client: b }]
  m.update(true, b)
  await flush(8)
  await step(() => holdOld?.())
  expect(m.latest()).toEqual([])
  await step(() => holdNew.forEach((fn) => fn()), 10)
  expect(picks()).toEqual([['shared', 'New', 'new-inst']])
})
it('retries failed peers once on reopen and indexes relay epochs O(1)', async () => {
  const hosts = Array.from({ length: 5 }, (_, i) => mkH(`runtime:c-${i}`, `ic-${i}`))
  let [fail0, zCalls, visits] = [true, 0, 0]
  const mac = mkClient((m, e, req, id) =>
    m === 'bots.list' && e === 'runtime:c-0' && ++zCalls && fail0
      ? (err(req, id), null)
      : { hosts, inst: e ? `ic-${e.slice(10)}` : 'im', bots: e ? [bot(`b-${e}`, e)] : [] }
  )
  st.clients = [{ hostId: 'p0', client: mac }]
  const m = mount('p0', mac)
  await flush(10)
  expect([zCalls, m.latest().length]).toEqual([1, 4])
  fail0 = false
  await m.reopen(10)
  expect([zCalls, m.latest().length]).toEqual([2, 5])
  const raw = Array.from({ length: 50 }, (_, i) => mkH(`runtime:e-${i}`, `ie-${i}`))
  let cur: readonly relay.MobileRelayHost[] = new Proxy(raw, {
    get: (t, p, r) => (typeof p === 'string' && /^\d+$/.test(p) && visits++, Reflect.get(t, p, r))
  })
  const holdMid: (() => void)[] = []
  const base = mkClient((m, e, req, id) =>
    m === 'status.get' && e === 'runtime:e-49'
      ? (holdMid.push(() => req.resolve(fakes.rpcSuccess(id, toRes(m, { inst: 'ie-49' })))), null)
      : { hosts: cur, inst: `ie-${e?.slice(10)}` }
  )
  const feed = relayHostsFeed(base)
  await feed.read()
  visits = 0
  const ex = (i: number) => `runtime:e-${i}` as const
  const go = (i: number) =>
    pairedServerHostQuery.fetch(scopeExec(base, ex(i)), { exec: ex(i) }, {}, undefined, QR)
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
