// Guards #69245: opening `@` on mobile reads only the active host's bot roster,
// without fanning out bot-listing or SOUL.md reads across paired/relayed hosts.
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, useEffect } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BOTS_CHAT_MENTIONS_RUNTIME_CAPABILITY,
  BOTS_MOBILE_RUNTIME_CAPABILITY
} from '../../../../../../src/shared/bot-runtime-capabilities'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import {
  MOBILE_RELAY_HOSTS_LIST_METHOD,
  type MobileRelayHost
} from '../../../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { PairedServerListItem } from '../../../../../../src/shared/rpc-contract/paired-server-asks-params'
import {
  countIo,
  expectIoAtScale
} from '../../../../../../src/shared/testing/operation-count.test-support'
import * as hStore from '../../../../bots/core/host-bot-store'
const { publishHostBots } = hStore
import * as hRead from '../../../../bots/core/host-bots-read'
import type { PhoneBot } from '../../../../bots/core/host-bots-operations'
import * as roomMentions from '../../../../../../src/shared/native-chat/input/native-chat-room-mentions'
import * as tgt from '../../../../../../src/shared/bots/chats/bot-mention-targets'
import * as avatarFacts from '../../../../bots/host-bot-row-facts'
import { remotePurposesCacheSizeForTests } from '../../../../bots/hosts/mobile-cross-host-purposes'
import { mobilePairedServerHostStore } from '../../../../bots/hosts/paired-server-host-query'
import { botPurposesQuery, useBotPurposes } from '../../../../bots/create/use-bot-purposes'
import { HostStatusGatesContext } from '../../../../components/host-connection/host-protocol-gates-context'
import type { HostCatalogEntry } from '../../../../host-catalog/host-profile'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { hostQueryOptions } from '../../../../query/host-query'
import { scopeRpcClientToExecutionHost } from '../../../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../../../../worktree/execution-hosts/relay-hosts-feed'
import { useMobileNativeChatMentionBotMenu } from './use-mobile-native-chat-mention-bot-menu'
import {
  useMobileNativeChatMentionBots,
  type MentionBots
} from './use-mobile-native-chat-mention-bots'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => true }) },
  Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios ?? spec.default }
}))

vi.mock('expo-constants', () => ({ default: {} }))
vi.mock('expo-file-system', () => ({ Directory: class {}, File: class {}, Paths: {} }))
vi.mock('expo-notifications', () => ({}))
vi.mock('expo-network', () => ({
  getNetworkStateAsync: async () => ({ isConnected: true, isInternetReachable: true }),
  addNetworkStateListener: () => ({ remove: () => {} })
}))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {}
}))

const catalogState = vi.hoisted(() => {
  const entries: HostCatalogEntry[] = []
  return { entries }
})
const rpcState: { current: unknown } = vi.hoisted(() => ({ current: null }))

vi.mock('../../../../host-catalog/host-store', () => ({
  loadHostCatalog: async () => catalogState.entries
}))
vi.mock('../../../../transport/connection/rpc-client-context-contract', () => ({
  useOptionalRpcClientContext: () => rpcState.current
}))

let curT = (_k: string, f?: string) => f ?? ''
vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => curT
}))
vi.mock('./mobile-native-chat-recent-mentions', () => ({
  useMobileNativeChatRecentMentions: () => [],
  recordMobileNativeChatRecentMention: () => {}
}))

const CAPABILITIES = [
  BOTS_MOBILE_RUNTIME_CAPABILITY,
  BOTS_CHAT_MENTIONS_RUNTIME_CAPABILITY,
  MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY
] as const

const makeBot = (id: string, name: string): PhoneBot => ({
  id,
  name,
  folder: id,
  folderWorkspaceId: `fw-${id}`,
  avatar: null,
  avatarColor: undefined,
  avatarOutfit: undefined,
  paused: false,
  agent: 'claude',
  permissionMode: undefined,
  launch: undefined,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  slackApps: undefined,
  linear: null,
  linearWorkspaces: undefined,
  github: null,
  google: undefined,
  lookAround: undefined,
  tidyUp: undefined,
  skillProjects: undefined,
  itemsStale: undefined,
  cancelledWaits: undefined,
  chatSessionId: null,
  chatStartedAt: undefined,
  offerAnswers: undefined,
  acceptedOffers: undefined,
  shareViewer: undefined,
  sharedFrom: undefined,
  createdAt: 1,
  updatedAt: 1
})

function makeRelayHosts(count: number): MobileRelayHost[] {
  return Array.from({ length: count }, (_, index) => ({
    hostId: `runtime:srv-${index}`,
    label: `Server ${index}`,
    health: 'available',
    relay: 'ready',
    installationId: `inst-srv-${index}`
  }))
}

function makePairedCatalog(count: number): HostCatalogEntry[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `paired-${index}`,
    name: `Paired ${index}`,
    endpoint: `https://paired-${index}.example.test`,
    publicKeyB64: Buffer.from(`paired-key-${index}`).toString('base64'),
    lastConnected: 1,
    credentialStatus: 'ready',
    profile: null
  }))
}

function makePairedServers(count: number): PairedServerListItem[] {
  return Array.from({ length: count }, (_, index) => ({
    environmentId: `srv-${index}`,
    serverName: `Server ${index}`,
    serverKey: `key-${index}`,
    platform: 'linux',
    access: 'allowed',
    supported: true
  }))
}

function wireAutoResponses(
  client: FakeRpcClient,
  hosts: readonly MobileRelayHost[],
  pairedServers: readonly PairedServerListItem[]
): void {
  const answer = (method: string, params: unknown): unknown => {
    if (
      method === 'mobileRelay.request' &&
      typeof params === 'object' &&
      params !== null &&
      'method' in params &&
      typeof params.method === 'string'
    ) {
      return answer(params.method, 'params' in params ? params.params : undefined)
    }
    if (method === MOBILE_RELAY_HOSTS_LIST_METHOD) {
      return { hosts }
    }
    if (method === 'status.get') {
      return {
        capabilities: [...CAPABILITIES],
        installationId: 'inst-desktop',
        runtimeId: 'rt-desktop'
      }
    }
    if (method === 'bots.list') {
      return {
        bots: [makeBot('bot-1', 'Helper')],
        botsEnabled: true,
        hideBotCreatedWorkspaces: false
      }
    }
    if (method === 'bots.roster') {
      return { bots: [{ id: 'bot-1', specialty: 'Reviews changes' }] }
    }
    if (method === 'pairedServerAsks.servers') {
      return { servers: pairedServers }
    }
    return {}
  }
  const baseRequest = client.sendRequest.bind(client)
  client.sendRequest = (method, params, options) => {
    const promise = baseRequest(method, params, options)
    const pending = client.requests.at(-1)
    pending?.resolve(rpcSuccess(`rpc-${client.requests.length}`, answer(method, params)))
    return promise
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => notifyManager.schedule(resolve))
    })
  }
}

describe('open @ menu operation-count contract (#69245)', () => {
  afterEach(() => {
    mobilePairedServerHostStore.prune(new Set())
    vi.restoreAllMocks()
  })

  it('keeps RPC reads flat across N and 10N paired hosts when opening @', async () => {
    const io = countIo()
    try {
      await expectIoAtScale(
        async (size) => {
          const pairedHostId = `host-mention-${size}`
          const hostKey = hRead.hostBotsKey(pairedHostId)
          catalogState.entries.splice(0, catalogState.entries.length, ...makePairedCatalog(size))
          const client = createFakeRpcClient()
          wireAutoResponses(client, makeRelayHosts(size), makePairedServers(size))
          publishHostBots(hostKey, {
            bots: [makeBot('bot-1', 'Helper')],
            hideBotCreated: false
          })
          const feed = relayHostsFeed(client)
          for (const h of (await feed.read()) ?? []) {
            const sc = scopeRpcClientToExecutionHost(client, h.hostId)
            const k = hRead.hostBotsKey(pairedHostId, h.hostId)
            const [s, ep] = [hRead.botListSource(sc), hRead.botListEpoch(sc, h.hostId, feed)]
            publishHostBots(k, { bots: [], hideBotCreated: false }, s, h.installationId ?? null, ep)
          }

          let api: MentionBots | undefined
          function Probe() {
            api = useMobileNativeChatMentionBots(true, {
              client,
              hostKey,
              pairedHostId
            })
            return null
          }

          let renderer!: ReactTestRenderer
          const queryClient = new QueryClient()
          act(() => {
            renderer = create(
              createElement(
                QueryClientProvider,
                { client: queryClient },
                createElement(
                  HostStatusGatesContext.Provider,
                  {
                    value: {
                      hostCapabilities: [...CAPABILITIES],
                      desktopAppVersion: '1.0.0',
                      compatVerdict: { kind: 'ok' },
                      hostProtocolWindow: { protocolVersion: 1, minCompatibleMobileVersion: 1 },
                      statusPending: false,
                      statusReadable: true,
                      floatingWorkspaceEnabled: false,
                      hostInstallationId: 'inst-desktop'
                    }
                  },
                  createElement(Probe)
                )
              )
            )
          })
          await flushMicrotasks()
          io.spy('rpc', client, 'sendRequest')
          return { renderer, getApi: () => api }
        },
        async ({ getApi }) => {
          act(() => {
            getApi()?.opened(true)
          })
          await flushMicrotasks()
          expect(getApi()?.bots[0]?.purpose).toBe('Reviews changes')
        },
        {
          n: 5,
          ceiling: { fs: 0, rpc: 1, sql: 0 },
          io,
          cleanup: ({ renderer }) => {
            catalogState.entries.length = 0
            act(() => {
              renderer.unmount()
            })
          }
        }
      )
    } finally {
      io.restore()
    }
  })

  const runScale = async (n: number, mode: 'cold' | 'extras' | 'reopen' | 'mixed') => {
    const [id, hosts, client] = [`sc-${n}-${mode}`, makeRelayHosts(n), createFakeRpcClient()]
    const [hostKey, isR, isM] = [hRead.hostBotsKey(id), mode === 'reopen', mode === 'mixed']
    let [inF, pk, fail1, open, sib, surv] = [0, 0, mode === 'extras', false, false, false]
    const [sent, queue, sc]: [string[], (() => void)[], [number, number]] = [[], [], [0, 0]]
    const [loc, fp] = [makeBot('local-1', 'Local'), 'S7Bvjk46dxXSAdVz0KpCN2LlXavWGiwCJ4-lbMbSlOA']
    const rem10 = Array.from({ length: 10 }, (_, j) => makeBot(`b-${j}`, `B${j}`))
    const mkP = (i: number) => ({ hostId: `p-${id}-${i}`, client: createFakeRpcClient() })
    const peers = isR || isM ? Array.from({ length: n }, (_, i) => mkP(i)) : []
    const [sRow, c0] = [{ ...makePairedServers(1)[0]!, serverKey: fp }, makePairedCatalog(1)[0]!]
    const catOf = (hId: string, k = '') => ({ ...c0, id: hId, name: hId, publicKeyB64: k })
    const pub = 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc='
    const cList = [catOf(id, pub), ...peers.map((p) => catOf(p.hostId))]
    void ((isR || isM) && catalogState.entries.splice(0, 999, ...cList))
    const attach = (c: FakeRpcClient, pId?: string) => {
      const base = c.sendRequest.bind(c)
      c.sendRequest = (m, p, o) => {
        pk = Math.max(pk, ++inF)
        const t = typeof o?.envelope?.executionHost === 'string' ? o.envelope.executionHost : ''
        sent.push(pId ? `${m}@${pId}` : t ? `${m}@${t}` : m)
        const [pr, req] = [base(m, p, o).finally(() => void --inF), c.requests.at(-1)!]
        const fail = fail1 && t === 'runtime:srv-0' && m === 'bots.list' && !(fail1 = false)
        const inst = pId ? `inst-${pId}` : t ? `inst-${t.slice(8)}` : 'inst-desktop'
        const st = { capabilities: [...CAPABILITIES], hostDescriptor: { installationId: inst } }
        const [bots, sp] = [pId || t ? rem10 : [loc], pId || t ? 'Pull request review' : 'Reviews']
        const map: Record<string, unknown> = {
          [MOBILE_RELAY_HOSTS_LIST_METHOD]: { hosts: isR ? [] : hosts },
          'status.get': st,
          'pairedServerAsks.servers': { servers: pId ? [sRow] : [] },
          'bots.list': { bots, botsEnabled: true, hideBotCreatedWorkspaces: false },
          'bots.roster': { bots: [{ id: pId || t ? 'b-0' : 'local-1', specialty: sp }] }
        }
        const ok = () => req.resolve(rpcSuccess('r', map[m] ?? {}))
        return (queue.push(() => void (fail ? req.reject(new Error('f')) : ok())), pr)
      }
    }
    void (attach(client), peers.forEach((p) => attach(p.client, p.hostId)))
    const [qc, h] = [new QueryClient(), createElement]
    const pOpt = { clientId: hRead.botClientId(client) }
    const pKey = hostQueryOptions(botPurposesQuery, client, id, { exec: 'local' }, pOpt).queryKey
    if (isR || isM) {
      publishHostBots(hostKey, { bots: [loc], hideBotCreated: false })
      qc.setQueryData(pKey, new Map([['local-1', 'Old']]), { updatedAt: Date.now() - 5000 })
    }
    const avSpy = vi.spyOn(avatarFacts, 'mobileBotAvatarSource')
    const rkSpy = vi.spyOn(roomMentions, 'rankNativeChatRoomMembers')
    const men = { mode: 'mention', query: '', triggerKey: '@:0', start: 0, end: 1 } as const
    const tgt0 = { client, hostKey, pairedHostId: id }
    let api!: MentionBots
    let cur = tgt0
    const eSib = () => ((sc[0] += 1), () => void (sc[1] += 1))
    const Sib = () => (useMobileNativeChatMentionBots(false, tgt0), useEffect(eSib, []), null)
    const Surv = () => (useBotPurposes(client, id, 'local', true), null)
    const Probe = (p: { open: boolean; sibling: boolean; surv: boolean; cur: typeof tgt0 }) => {
      api = useMobileNativeChatMentionBots(true, p.cur)!
      const bm = useMobileNativeChatMentionBotMenu(api)
      void (p.open && bm.listed(men, ['README.md']))
      return h('div', null, p.sibling ? h(Sib) : null, p.surv ? h(Surv) : null)
    }
    const g1 = { statusPending: false, statusReadable: true, floatingWorkspaceEnabled: false }
    const g2 = { desktopAppVersion: '1', compatVerdict: { kind: 'ok' as const } }
    const g3 = { protocolVersion: 1, minCompatibleMobileVersion: 1 }
    const g4 = { hostCapabilities: [...CAPABILITIES], hostInstallationId: 'inst-desktop' }
    const gates = { ...g1, ...g2, ...g4, hostProtocolWindow: g3 }
    const all = [{ hostId: id, client }, ...peers]
    const [hS, stMap] = [new Map<string, () => void>(), new Map<string, string>()]
    const subscribeHostState = (k: string, f: () => void) => (hS.set(k, f), () => void hS.delete(k))
    const subscribeAllHosts = (fn: () => void) => subscribeHostState('', fn)
    const [getState, getAllClients] = [(k: string) => stMap.get(k) ?? 'connected', () => all]
    const ctx = { getState, getAllClients, subscribeAllHosts, subscribeHostState }
    rpcState.current = isR || isM ? ctx : null
    const P = HostStatusGatesContext.Provider
    const pr = () => h(P, { value: gates }, h(Probe, { open, sibling: sib, surv, cur }))
    const mk = () => h(QueryClientProvider, { client: qc }, pr())
    let r!: ReactTestRenderer
    act(() => void (r = create(mk())))
    const drain = async (stop?: () => boolean) => {
      await flushMicrotasks()
      while (queue.length > 0 && !stop?.()) {
        void (await act(async () => queue.shift()!()), await flushMicrotasks())
      }
    }
    const upd = () => act(() => r.update(mk()))
    const setOpen = (v: boolean) => ((open = v), act(() => (api.opened(v), r.update(mk()))))
    const em = () => act(() => client.streams.at(-1)?.emit({ type: 'botsChanged', kinds: ['bot'] }))
    void (setOpen(true), await act(async () => void (await Promise.resolve())))
    if (isR) {
      await drain(() => sent.length >= 6 && inF === 4)
      act(() => client.streams[0]?.emit({ type: 'ready' }))
      void (em(), setOpen(false), await drain(), expect(sent.includes('bots.roster')).toBe(false))
      void (setOpen(true), await drain(() => sent.length >= 13 && inF === 4))
      void ((sib = true), upd(), (sib = false), upd())
      expect(`${inF},${sc[0]},${sc[1]}`).toBe('4,1,1')
    }
    if (isM) {
      await drain(() => sent.includes('bots.roster@runtime:srv-0'))
      act(() => hStore.publishHostBot(`${id}\nruntime:srv-0`, { ...rem10[0]!, name: 'Ed0' }, qc))
    }
    void (!isR && !isM && expect(sent[0]).toBe('status.get'), await drain())
    if (isR && n === 5) {
      const rCnt = () => sent.filter((s) => s === 'bots.roster').length
      const [n0, spy] = [rCnt(), vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000)]
      void ((surv = true), upd(), em(), setOpen(false), await drain(), spy.mockRestore())
      void (expect(rCnt()).toBe(n0 + 1), (surv = false), setOpen(true), await drain())
    }
    const coldProj = avSpy.mock.calls.filter(([b]) => b.id !== 'local-1').length
    const isRem = (m: { key?: string }) => m.key?.includes('\nruntime:')
    const coldRank = rkSpy.mock.calls.reduce((s, [ms]) => s + ms.filter(isRem).length, 0)
    void (mode === 'extras' && (setOpen(false), setOpen(true), await drain()))
    const remRows = api.bots.filter((b) => b.server || b.client).length
    if (isM) {
      const [p0, bRef, pRef] = [avSpy.mock.calls.length, api.bots, api.findPillBot]
      const lk = vi.spyOn(tgt, 'createScopedBotLookup')
      for (let i = 0; i < 10; i++) {
        void (setOpen(false), setOpen(true), await drain())
      }
      const f = (a: string, b?: string, x?: string) => api.findPillBot?.(a, b, x)
      const w = `${avSpy.mock.calls.length - p0},${lk.mock.calls.length},${api.bots === bRef},${api.findPillBot === pRef}`
      const pills = `${f('b-0', 'srv-0')?.server},${f('b-0', 'srv-0')?.name},${f('b-0', undefined, `inst-p-${id}-0`)?.client}`
      const [s0, pL] = [sent.length, mkP(9)]
      void ((curT = (_k, fb) => `FR:${fb ?? ''}`), upd())
      const tr = `${sent.length - s0},${f('b-0', 'srv-0')?.purpose}`
      const iL = ((curT = (_k, fb) => fb ?? ''), `inst-${pL.hostId}`)
      void (attach(pL.client, pL.hostId), catalogState.entries.push(catOf(pL.hostId)), all.push(pL))
      void (stMap.set(pL.hostId, 'connecting'), act(() => hS.get('')?.()))
      const preL = (await drain(), !!f('b-0', undefined, iL))
      void (stMap.set(pL.hostId, 'connected'), act(() => hS.get(pL.hostId)?.()))
      const late = (await drain(), `${preL},${f('b-0', undefined, iL)?.client}`)
      const p0h = (setOpen(false), peers[0]!)
      cur = { client: p0h.client, hostKey: hRead.hostBotsKey(p0h.hostId), pairedHostId: p0h.hostId }
      void (upd(), (cur = tgt0), upd())
      const sw = `${api.bots.filter((b) => b.server || b.client).length},${!!f('b-0', 'srv-0')}`
      const ex = `0,0,true,true|srv-0,Ed0,inst-p-${id}-0|0,FR:Pull request review|false,${iL}|0,false`
      expect(`${w}|${pills}|${tr}|${late}|${sw}`).toBe(ex)
    }
    const wch = hStore.evictUnwatchedHostBots(hostKey)
    const rOk = `${api.bots[0]?.purpose},${sent.includes('bots.roster')}`
    await act(async () => (api.opened(false), r.unmount()))
    const sz = `${wch},${mobilePairedServerHostStore.getSnapshot().size},${remotePurposesCacheSizeForTests()}`
    void (isR && expect(rOk).toBe('Reviews,true'), isM && expect(sz).toBe('false,0,0'))
    ;[catalogState.entries.length, rpcState.current] = [0, null]
    return (vi.restoreAllMocks(), [pk, coldProj, coldRank, remRows])
  }

  it('bounds cold, mixed, rapid reopen, sibling teardown, and cancelled roster', async () => {
    const [e5, c50] = [await runScale(5, 'extras'), await runScale(50, 'cold')]
    const [r5, r50] = [await runScale(5, 'reopen'), await runScale(50, 'reopen')]
    const m1 = await runScale(1, 'mixed')
    const res = `${e5.join(',')}|${c50.join(',')}|${r5[0]},${r5[3]},${r50[0]},${r50[3]},${m1[3]}`
    expect(res).toBe('4,40,40,50|4,500,1100,500|4,50,4,500,20')
  })
})
