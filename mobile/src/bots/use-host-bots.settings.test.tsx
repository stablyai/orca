import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BOTS_ITEMS_RUNTIME_CAPABILITY,
  BOTS_MOBILE_RUNTIME_CAPABILITY
} from '../../../src/shared/bot-runtime-capabilities'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { RelayHostsFeed } from '../worktree/execution-hosts/relay-hosts-feed'
import type { PhoneBot } from './host-bots-operations'
import { useHostBots } from './use-host-bots'

// The real listing reads, over RPC answered here. Only how often a server came back is set by hand:
// the relay hosts feed counts a server turning ready again, and each listing read is keyed by it.
const serverReturns = vi.hoisted(() => new Map<string, number>())
vi.mock('../worktree/execution-hosts/relay-hosts-feed', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../worktree/execution-hosts/relay-hosts-feed')>()
  return {
    ...actual,
    relayHostsFeed: (client: RpcClient): RelayHostsFeed => ({
      ...actual.relayHostsFeed(client),
      getServerReturns: (hostId: string) => {
        const count = serverReturns.get(hostId)
        return count === undefined ? undefined : { count, at: 0 }
      }
    })
  }
})
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => true }) },
  Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios ?? spec.default }
}))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {}
}))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback?: string) => fallback ?? ''
}))

const SERVER = 'runtime:srv' as const
const CAPABILITIES = [
  BOTS_MOBILE_RUNTIME_CAPABILITY,
  BOTS_ITEMS_RUNTIME_CAPABILITY,
  MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY
]
const up: MobileRelayHost = {
  hostId: SERVER,
  label: 'Server',
  health: 'available',
  relay: 'ready',
  installationId: 'inst-srv'
}
const down: MobileRelayHost = { ...up, health: 'disconnected', relay: 'unavailable' }

const bot: PhoneBot = {
  id: 'bot-1',
  name: 'Helper',
  folder: 'bot-1',
  folderWorkspaceId: 'fw-bot-1',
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
}

function answer(method: string): unknown {
  switch (method) {
    case 'status.get':
      return { capabilities: CAPABILITIES, installationId: 'inst-host', runtimeId: 'rt-host' }
    case 'bots.list':
      return { bots: [bot], botsEnabled: true, hideBotCreatedWorkspaces: false }
    case 'worktree.lineageList':
      return { lineage: {}, workspaceLineage: {} }
    case 'bots.access.list':
      return { ok: true, value: [] }
    case 'bots.upNext.unseen':
      return { unseen: {} }
    case 'bots.chats.own':
      return { chats: {} }
    case 'bots.groups.list':
      return { groups: [] }
    default:
      return {}
  }
}

/** The paired computer and its server, answering every read; a held server's reads wait. */
function fakeHosts() {
  const client = createFakeRpcClient()
  const held: (() => void)[] = []
  let holding = false
  const send = client.sendRequest.bind(client)
  client.sendRequest = (method, params, options) => {
    const reply = send(method, params, options)
    const sent = client.requests.at(-1)!
    const land = () => sent.resolve(rpcSuccess(`rpc-${client.requests.length}`, answer(method)))
    if (holding && options?.envelope?.executionHost === SERVER) {
      held.push(land)
    } else {
      land()
    }
    return reply
  }
  return {
    client,
    hold: () => {
      holding = true
    },
    release: () => {
      holding = false
      held.splice(0).forEach((land) => land())
    }
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 60; i += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
  }
}

describe("a server's bots back from dropping", () => {
  afterEach(() => {
    serverReturns.clear()
    vi.useRealTimers()
  })

  it('offer no settings from the listing read before it dropped, until read again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const hosts = fakeHosts()
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    let latest!: ReturnType<typeof useHostBots>
    function Page(props: { server: MobileRelayHost }) {
      latest = useHostBots({
        client: hosts.client,
        pairedHostId: 'mac-1',
        connState: 'connected',
        hostCapabilities: CAPABILITIES,
        hostLabel: 'Desktop',
        serverHosts: [props.server],
        confirmedServerHosts: [props.server]
      })
      return null
    }
    const page = (server: MobileRelayHost) =>
      createElement(QueryClientProvider, { client: queryClient }, createElement(Page, { server }))
    const server = () => latest.listings.find((listing) => listing.hostId === SERVER)
    let tree: ReactTestRenderer | undefined
    act(() => {
      tree = create(page(up))
    })
    await settle()
    expect(server()).toMatchObject({ kind: 'listed', takesItems: true })

    act(() => tree!.update(page(down)))
    await settle()
    expect(server()).toMatchObject({ kind: 'listed', bots: [{ id: 'bot-1' }] })

    // Back, and read again, but the read hasn't answered yet.
    hosts.hold()
    serverReturns.set(SERVER, 1)
    act(() => tree!.update(page(up)))
    await settle()
    expect(server()).toMatchObject({ kind: 'listed', bots: [{ id: 'bot-1' }] })
    expect(server()).not.toHaveProperty('offline')
    expect(server()).not.toHaveProperty('takesItems')

    // It answers as it did before it dropped.
    hosts.release()
    await settle()
    expect(server()).toMatchObject({ kind: 'listed', takesItems: true })
    act(() => tree!.unmount())
    queryClient.clear()
  })
})
