// Guards #69245: opening `@` on mobile reads only the active host's bot roster,
// without fanning out bot-listing or SOUL.md reads across paired/relayed hosts.
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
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
import * as roomMentions from '../../../../../../src/shared/native-chat/input/native-chat-room-mentions'
import * as avatarFacts from '../../../../bots/host-bot-row-facts'
import { clearRemotePurposesCacheForTests } from '../../../../bots/mobile-cross-host-purposes'
import {
  publishHostBotOthersWork,
  publishHostBots,
  publishHostBotStatuses
} from '../../../../bots/host-bot-store'
import { botListEpoch, botListSource, hostBotsKey } from '../../../../bots/host-bots-read'
import type { PhoneBot } from '../../../../bots/host-bots-operations'
import { mobilePairedServerHostStore } from '../../../../bots/paired-server-host-query'
import { HostStatusGatesContext } from '../../../../components/host-connection/host-protocol-gates-context'
import type { HostCatalogEntry } from '../../../../host-catalog/host-profile'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { scopeRpcClientToExecutionHost } from '../../../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../../../../worktree/execution-hosts/relay-hosts-feed'
import { useMobileNativeChatComposerMenu } from './use-mobile-native-chat-composer-menu'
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

vi.mock('../../../../host-catalog/host-store', () => ({
  loadHostCatalog: async () => catalogState.entries
}))

const stableTranslate = (_key: string, fallback?: string) => fallback ?? ''
vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => stableTranslate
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

describe('open @ menu operation-count contract (#69245 & staggered cold scale)', () => {
  afterEach(() => {
    clearRemotePurposesCacheForTests()
    mobilePairedServerHostStore
      .getSnapshot()
      .forEach((_v, k) => mobilePairedServerHostStore.deleteEntry(k))
    vi.restoreAllMocks()
  })

  it('keeps warm-open RPC reads flat across N=5 and 10N=50 paired hosts (#69245)', async () => {
    const io = countIo()
    try {
      await expectIoAtScale(
        async (size) => {
          const pairedHostId = `host-mention-${size}`
          const hostKey = hostBotsKey(pairedHostId)
          const hosts = makeRelayHosts(size)
          catalogState.entries.splice(0, catalogState.entries.length, ...makePairedCatalog(size))
          const client = createFakeRpcClient()
          wireAutoResponses(client, hosts, makePairedServers(size))
          publishHostBots(hostKey, { bots: [makeBot('bot-1', 'Helper')], hideBotCreated: false })
          const feed = relayHostsFeed(client)
          await feed.read()
          for (const h of hosts) {
            const scoped = scopeRpcClientToExecutionHost(client, h.hostId)
            publishHostBots(
              hostBotsKey(pairedHostId, h.hostId),
              { bots: [], hideBotCreated: false },
              botListSource(scoped),
              h.installationId ?? null,
              botListEpoch(scoped, h.hostId, feed)
            )
          }

          let api: MentionBots | undefined
          function Probe() {
            api = useMobileNativeChatMentionBots(true, { client, hostKey, pairedHostId })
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

  const runStaggeredScale = async (hostCount: number, withExtras = false) => {
    const id = `scale-${hostCount}`
    const hosts = makeRelayHosts(hostCount)
    const client = createFakeRpcClient()
    const hostKey = hostBotsKey(id)
    let [inFlight, peak, failOnce, renders, draft] = [0, 0, withExtras, 0, '']
    const [sent, queue]: [string[], (() => void)[]] = [[], []]
    const baseSend = client.sendRequest.bind(client)
    const remote10 = Array.from({ length: 10 }, (_, j) => makeBot(`b-${j}`, `B${j}`))
    client.sendRequest = (m, p, o) => {
      peak = Math.max(peak, ++inFlight)
      const t =
        typeof o?.envelope?.executionHost === 'string' ? o.envelope.executionHost : undefined
      sent.push(t ? `${m}@${t}` : m)
      const pr = baseSend(m, p, o).finally(() => void --inFlight)
      const req = client.requests.at(-1)!
      const fail = failOnce && t === 'runtime:srv-0' && m === 'bots.list'
      failOnce = fail ? false : failOnce
      const inst = t ? `inst-${t.slice(8)}` : 'inst-desktop'
      const bots = t ? remote10 : [makeBot('local-1', 'Local')]
      const res: Record<string, unknown> = {
        [MOBILE_RELAY_HOSTS_LIST_METHOD]: { hosts },
        'status.get': { capabilities: [...CAPABILITIES], hostDescriptor: { installationId: inst } },
        'bots.list': { bots, botsEnabled: true, hideBotCreatedWorkspaces: false },
        'bots.roster': { bots: [{ id: t ? 'b-0' : 'local-1', specialty: 'Reviews' }] }
      }
      queue.push(() =>
        fail
          ? req.reject(new Error('fail'))
          : req.resolve(rpcSuccess(`r-${sent.length}`, res[m] ?? {}))
      )
      return pr
    }
    const avatarSpy = vi.spyOn(avatarFacts, 'mobileBotAvatarSource')
    const rankSpy = vi.spyOn(roomMentions, 'rankNativeChatRoomMembers')
    let api!: MentionBots
    let menu!: ReturnType<typeof useMobileNativeChatComposerMenu>
    const Probe = ({ enabled = true }: { enabled?: boolean }) => {
      renders += 1
      api = useMobileNativeChatMentionBots(enabled, { client, hostKey, pairedHostId: id })!
      menu = useMobileNativeChatComposerMenu({
        value: draft,
        onChangeText: (v) => void (draft = v),
        agent: 'claude',
        structuredCatalog: undefined,
        filePaths: ['README.md'],
        mentionBots: api,
        onNeedFiles: () => {},
        focusField: () => {}
      })
      return null
    }
    const [qc, h] = [new QueryClient(), createElement]
    const gates = {
      hostCapabilities: [...CAPABILITIES],
      desktopAppVersion: '1.0.0',
      compatVerdict: { kind: 'ok' as const },
      hostProtocolWindow: { protocolVersion: 1, minCompatibleMobileVersion: 1 },
      statusPending: false,
      statusReadable: true,
      floatingWorkspaceEnabled: false,
      hostInstallationId: 'inst-desktop'
    }
    const wrap = (en = true) =>
      h(
        QueryClientProvider,
        { client: qc },
        h(HostStatusGatesContext.Provider, { value: gates }, h(Probe, { enabled: en }))
      )
    let r!: ReactTestRenderer
    act(() => void (r = create(wrap(true))))
    if (withExtras) {
      expect([client.stateListeners(), sent.length, rankSpy.mock.calls.length]).toEqual([0, 0, 0])
      act(() => menu.openFileMenu())
      for (const q of ['@./src', '@/etc', '']) {
        draft = q
        act(() => (r.update(wrap(true)), menu.placeCaret(q.length)))
      }
      act(() => r.update(wrap(false)))
      expect(sent).toEqual([])
    }
    draft = '@'
    act(() => (r.update(wrap(true)), menu.placeCaret(1)))
    await act(async () => void (await Promise.resolve()))
    expect(sent[0]).toBe('status.get')
    const drain = async () => {
      await flushMicrotasks()
      while (queue.length > 0) {
        await act(async () => queue.shift()!())
        await flushMicrotasks()
      }
    }
    await drain()
    const coldProj = avatarSpy.mock.calls.filter(([b]) => b.id !== 'local-1').length
    const coldRank = rankSpy.mock.calls.reduce(
      (n, [ms]) => n + ms.filter((m) => m.key?.includes('\nruntime:')).length,
      0
    )
    const reopen = () => (act(() => api.opened(false)), act(() => api.opened(true)))
    if (withExtras) {
      reopen()
      await drain()
    }
    const [rpcsAfter, projAfter, botsRef] = [sent.length, avatarSpy.mock.calls.length, api.bots]
    for (let i = 0; i < 10; i++) {
      reopen()
      await flushMicrotasks()
    }
    expect([sent.length, avatarSpy.mock.calls.length, api.bots === botsRef]).toEqual([
      rpcsAfter,
      projAfter,
      true
    ])
    if (withExtras) {
      const localRow = menu.rows.find((row) => row.kind === 'bot' && !row.bot.server)
      if (localRow?.kind === 'bot') {
        act(() => menu.openBotChats(localRow))
      }
      const [afterDrill, rBefore] = [sent.length, renders]
      expect(sent.slice(rpcsAfter)).toEqual(['bots.chats'])
      const w = { chatIds: ['c'], paneKeys: [], dispatchIds: [], workspaces: [], automationIds: [] }
      for (let i = 0; i < 20; i++) {
        act(() => {
          publishHostBotStatuses(hostKey, new Map([['local-1', i % 2 ? 'working' : 'active']]))
          publishHostBotOthersWork(hostKey, { 'local-1': { ...w, chatIds: [`c-${i}`] } })
        })
      }
      expect([renders, sent.length]).toEqual([rBefore, afterDrill])
    }
    act(() => api.opened(false))
    await act(async () => r.unmount())
    vi.restoreAllMocks()
    return [peak, coldProj, coldRank, api.bots.filter((b) => b.server).length]
  }

  it('bounds staggered cold discovery at H=5 and H=50 x 10 bots to <=4 RPCs, linear projections, and geometric waves', async () => {
    expect(await runStaggeredScale(5, true)).toEqual([4, 40, 40, 50])
    expect(await runStaggeredScale(50)).toEqual([4, 500, 1100, 500])
  })
})
