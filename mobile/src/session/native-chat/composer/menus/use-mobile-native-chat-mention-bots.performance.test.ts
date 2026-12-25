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
import { publishHostBots } from '../../../../bots/host-bot-store'
import { hostBotsKey } from '../../../../bots/host-bots-read'
import type { PhoneBot } from '../../../../bots/host-bots-operations'
import { HostStatusGatesContext } from '../../../../components/host-connection/host-protocol-gates-context'
import type { HostCatalogEntry } from '../../../../host-catalog/host-profile'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { relayHostsFeed } from '../../../../worktree/execution-hosts/relay-hosts-feed'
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

vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback?: string) => fallback ?? ''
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
    vi.restoreAllMocks()
  })

  it('keeps RPC reads flat across N and 10N paired hosts when opening @', async () => {
    const io = countIo()
    try {
      await expectIoAtScale(
        async (size) => {
          const pairedHostId = `host-mention-${size}`
          const hostKey = hostBotsKey(pairedHostId)
          catalogState.entries.splice(0, catalogState.entries.length, ...makePairedCatalog(size))
          const client = createFakeRpcClient()
          wireAutoResponses(client, makeRelayHosts(size), makePairedServers(size))
          publishHostBots(hostKey, {
            bots: [makeBot('bot-1', 'Helper')],
            hideBotCreated: false
          })
          await relayHostsFeed(client).read()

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
          n: 2,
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
})
