import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement as h } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as caps from '../../../src/shared/bot-runtime-capabilities'
import { makeTestBot } from '../../../src/shared/bots/bot.test-fixture'
import { crossHostBotMentionToken } from '../../../src/shared/bots/bot-mention-targets'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY as RLY_CAP } from '../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import * as rlyH from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { HostCatalogEntry } from '../host-catalog/host-profile'
import * as fakes from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import * as mb from '../session/native-chat/composer/menus/use-mobile-native-chat-mention-bots'
import { clearRemotePurposesCacheForTests } from './mobile-cross-host-purposes'
import { publishHostBots } from './host-bot-store'
import { phoneBotSchema } from './host-bots-operations'
import { hostBotsKey } from './host-bots-read'
import { mobilePairedServerHostStore } from './paired-server-host-query'

const noop = () => {}
const ctx: { rpc: unknown; caps: string[]; cat: HostCatalogEntry[] } = vi.hoisted(() => ({
  rpc: null,
  caps: [],
  cat: []
}))
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: noop }) },
  Platform: { OS: 'ios', select: (s: Record<string, unknown>) => s.ios ?? s.default }
}))
vi.mock('../host-catalog/host-store', () => ({ loadHostCatalog: async () => ctx.cat }))
vi.mock('../transport/connection/rpc-client-context-contract', () => ({
  useOptionalRpcClientContext: () => ctx.rpc
}))
vi.mock('../components/host-connection/host-protocol-gates-context', () => {
  const g = () => ({ hostCapabilities: ctx.caps, hostInstallationId: 'inst-mac' })
  return { useHostProtocolGates: g, useOptionalHostProtocolGates: g }
})

const CAPS = [
  caps.BOTS_MOBILE_RUNTIME_CAPABILITY,
  caps.BOTS_CHAT_MENTIONS_RUNTIME_CAPABILITY,
  RLY_CAP
]
const bot = (id: string, name: string, paused = false) =>
  phoneBotSchema.parse(makeTestBot({ id, name, paused }))
const relay = (hostId: `runtime:${string}`, label: string, installationId: string) =>
  ({
    hostId,
    label,
    health: 'available',
    relay: 'ready',
    installationId
  }) satisfies rlyH.MobileRelayHost
const flush = async () => {
  for (let i = 0; i < 12; i++) {
    await act(async () => new Promise<void>((r) => notifyManager.schedule(r)))
  }
}
const wire = (c: fakes.FakeRpcClient, fn: (m: string, t?: string) => unknown) => {
  const base = c.sendRequest.bind(c)
  c.sendRequest = (m, p, o) => {
    const pr = base(m, p, o)
    const req = c.requests.at(-1)!
    const t = typeof o?.envelope?.executionHost === 'string' ? o.envelope.executionHost : undefined
    const v = fn(m, t)
    if (v instanceof Error) {
      req.reject(v)
    } else {
      req.resolve(fakes.rpcSuccess(`r-${c.requests.length}`, v))
    }
    return pr
  }
}
let tree: ReactTestRenderer | undefined
afterEach(async () => {
  await act(async () => tree?.unmount())
  ;[tree, ctx.cat.length, ctx.rpc] = [undefined, 0, null]
  clearRemotePurposesCacheForTests()
  mobilePairedServerHostStore
    .getSnapshot()
    .forEach((_v, k) => mobilePairedServerHostStore.deleteEntry(k))
})

describe('useMobileCrossHostMentions', () => {
  it('handles dup IDs, offline/paused, relay failure, reconnect, eviction, paired tokens, and O(1) pill lookup', async () => {
    let st: 'connected' | 'disconnected' = 'connected'
    let [gen, failRelay] = [1, false]
    let hosts = [relay('runtime:env-1', 'Linux', 'inst-1'), relay('runtime:env-e', 'Empty', 'ie')]
    let remote = [bot('dup', 'Remote'), bot('p1', 'Paused', true)]
    const mac = fakes.createFakeRpcClient({ getState: () => st, getGeneration: () => gen })
    const wsl = fakes.createFakeRpcClient()
    const seen: string[] = []
    const c0 = { endpoint: '', lastConnected: 1, credentialStatus: 'ready' as const, profile: null }
    ctx.cat.push(
      {
        ...c0,
        id: 'h-mac',
        name: 'M',
        publicKeyB64: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc='
      },
      { ...c0, id: 'h-wsl', name: 'W', publicKeyB64: '' }
    )
    const stR = (m: string, id: string) => ({
      capabilities: CAPS,
      machineName: m,
      hostDescriptor: { installationId: id }
    })
    wire(mac, (m, t) => {
      if (m === rlyH.MOBILE_RELAY_HOSTS_LIST_METHOD) {
        return failRelay ? new Error('down') : { hosts }
      }
      if (m === 'status.get') {
        return stR('Mac', hosts.find((x) => x.hostId === t)?.installationId ?? 'inst-mac')
      }
      if (m === 'bots.list') {
        const bots = t === 'runtime:env-1' ? remote : []
        return { bots, botsEnabled: true, hideBotCreatedWorkspaces: false }
      }
      if (m === 'bots.roster' && t) {
        seen.push(t)
      }
      return { servers: [], bots: [{ id: 'dup', specialty: 'Ops' }] }
    })
    const fp = 'S7Bvjk46dxXSAdVz0KpCN2LlXavWGiwCJ4-lbMbSlOA'
    const wslR: Record<string, unknown> = {
      'status.get': stR('WSL', 'inst-wsl'),
      'pairedServerAsks.servers': {
        servers: [
          { environmentId: 'e', serverName: 'M', serverKey: fp, access: 'allowed', supported: true }
        ]
      },
      'bots.list': { bots: [bot('dup', 'WSL')], botsEnabled: true, hideBotCreatedWorkspaces: false }
    }
    wire(wsl, (m) => wslR[m] ?? { bots: [] })
    publishHostBots(hostBotsKey('h-mac'), { bots: [bot('dup', 'Local')], hideBotCreated: false })
    const rpcCtx = {
      getState: (k: string) => (k === 'h-mac' ? mac.getState() : wsl.getState()),
      getAllClients: () => [
        { hostId: 'h-mac', client: mac },
        { hostId: 'h-wsl', client: wsl }
      ],
      subscribeAllHosts: () => noop,
      subscribeHostState: () => noop
    }
    let api!: mb.MentionBots
    const open = async (c: fakes.FakeRpcClient, id: string, hostCaps = [...CAPS]) => {
      ;[ctx.rpc, ctx.caps] = [id === 'h-mac' ? rpcCtx : null, hostCaps]
      const target = { client: c, hostKey: hostBotsKey(id), pairedHostId: id }
      const Probe = () => ((api = mb.useMobileNativeChatMentionBots(true, target)!), null)
      const root = h(QueryClientProvider, { client: new QueryClient() }, h(Probe))
      act(() => void (tree = create(root)))
      act(() => api.opened(true))
      await flush()
    }
    await open(mac, 'h-mac')
    const p = api.findPillBot!
    const [sB, cB] = [p('dup', 'env-1'), p('dup', undefined, 'inst-wsl')]
    const rows = api.bots
      .map((b) => `${b.name}:${b.server ?? b.client ?? ''}:${b.hostOffline ?? ''}:${b.paused}`)
      .join(',')
    expect(rows).toBe(
      'Local:::false,Remote:env-1:false:false,Paused:env-1:false:true,WSL:inst-wsl:false:false'
    )
    expect(seen).toEqual(['runtime:env-1'])
    expect(p('dup')?.name).toBe('Local')
    expect(p('dup', 'env-x') ?? p('dup', undefined, 'inst-x')).toBeUndefined()
    expect(sB && crossHostBotMentionToken(sB, sB)).toBe('[Bot: Remote](bot:dup@env-1)')
    expect(cB && crossHostBotMentionToken(cB, cB)).toBe('[Bot: WSL](bot:dup@client:inst-wsl)')
    const recon = async (fail: boolean, g: number) => {
      st = 'disconnected'
      act(() => mac.pushState('disconnected'))
      ;[failRelay, st, gen] = [fail, 'connected', g]
      act(() => mac.pushState('connected'))
      await flush()
    }
    await recon(true, 2)
    expect(api.findPillBot?.('dup', 'env-1')?.hostOffline).toBe(true)
    remote = [bot('dup', 'Remote v2')]
    await recon(false, 3)
    expect(api.bots.find((b) => b.server === 'env-1')?.name).toBe('Remote v2')
    ;[hosts, remote] = [[relay('runtime:env-1', 'Linux', 'inst-NEW')], []]
    await recon(false, 4)
    expect(api.bots.filter((b) => b.server === 'env-1')).toEqual([])
    await act(async () => tree?.unmount())
    const bare = fakes.createFakeRpcClient()
    publishHostBots(hostBotsKey('h-bare'), { bots: [bot('b1', 'Bare')], hideBotCreated: false })
    await open(bare, 'h-bare', [caps.BOTS_MOBILE_RUNTIME_CAPABILITY])
    expect(bare.requests.some((r) => r.method === rlyH.MOBILE_RELAY_HOSTS_LIST_METHOD)).toBe(false)
  })
})
