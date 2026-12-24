// Guards #69639: reopening the phone host page reuses cached bot listings
// instead of re-reading every host and relayed server on each page open.
import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BOTS_CREATE_RUNTIME_CAPABILITY,
  BOTS_GROUPS_RUNTIME_CAPABILITY,
  BOTS_MOBILE_RUNTIME_CAPABILITY
} from '../../../src/shared/bot-runtime-capabilities'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { countIo, expectIoAtScale } from '../../../src/shared/testing/operation-count.test-support'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { PhoneBot } from './host-bots-operations'
import { useHostBots } from './use-host-bots'

vi.mock('../transport/connection/client-context', () => {
  const context = {
    getAllClients: () => [],
    subscribeAllHosts: () => () => {}
  }
  return { useRpcClientContext: () => context }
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

const CAPABILITIES = [
  BOTS_MOBILE_RUNTIME_CAPABILITY,
  BOTS_CREATE_RUNTIME_CAPABILITY,
  BOTS_GROUPS_RUNTIME_CAPABILITY,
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

function makeServers(count: number): MobileRelayHost[] {
  return Array.from({ length: count }, (_, index) => ({
    hostId: `runtime:srv-${index}`,
    label: `Server ${index}`,
    health: 'available',
    relay: 'ready',
    installationId: `inst-srv-${index}`
  }))
}

function wireAutoResponses(client: FakeRpcClient): void {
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
    if (method === 'status.get') {
      return { capabilities: [...CAPABILITIES], installationId: 'inst-host', runtimeId: 'rt-host' }
    }
    if (method === 'bots.list') {
      return {
        bots: [makeBot('bot-1', 'Helper')],
        botsEnabled: true,
        hideBotCreatedWorkspaces: false
      }
    }
    if (method === 'worktree.lineageList') {
      return { lineage: {}, workspaceLineage: {} }
    }
    if (method === 'bots.access.list') {
      return { ok: true, value: [] }
    }
    if (method === 'bots.upNext.unseen') {
      return { unseen: {} }
    }
    if (method === 'folderWorkspace.list') {
      return { folderWorkspaces: [] }
    }
    if (method === 'bots.chats.own') {
      return { chats: {} }
    }
    if (method === 'bots.groups.list') {
      return { groups: [] }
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

async function flushPending(isDone?: () => boolean): Promise<void> {
  for (let i = 0; i < 60; i += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    if (isDone?.()) {
      return
    }
  }
}

describe('open phone host page operation-count contract (#69639)', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('issues zero RPC reads when reopening the phone host page at N and 10N relayed servers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const io = countIo()
    try {
      await expectIoAtScale(
        async (size) => {
          const queryClient = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: Infinity } }
          })
          const client = createFakeRpcClient()
          wireAutoResponses(client)
          const servers = makeServers(size)
          const pairedHostId = `host-page-${size}`
          let latest!: ReturnType<typeof useHostBots>

          function HostPage() {
            latest = useHostBots({
              client,
              pairedHostId,
              connState: 'connected',
              hostCapabilities: CAPABILITIES,
              hostLabel: 'Desktop',
              serverHosts: servers,
              confirmedServerHosts: servers
            })
            return null
          }

          let firstOpen!: { unmount: () => void }
          act(() => {
            firstOpen = create(
              createElement(QueryClientProvider, { client: queryClient }, createElement(HostPage))
            )
          })
          await flushPending(() => !latest.pending && latest.listings.length === size + 1)
          expect(latest.pending).toBe(false)
          expect(latest.listings).toHaveLength(size + 1)
          act(() => {
            firstOpen.unmount()
          })

          io.spy('rpc', client, 'sendRequest')
          let reopened: { unmount: () => void } | null = null
          return {
            queryClient,
            HostPage,
            getLatest: () => latest,
            setReopened: (next: { unmount: () => void }) => {
              reopened = next
            },
            getReopened: () => reopened
          }
        },
        async ({ queryClient, HostPage, getLatest, setReopened }, size) => {
          let view!: { unmount: () => void }
          act(() => {
            view = create(
              createElement(QueryClientProvider, { client: queryClient }, createElement(HostPage))
            )
          })
          setReopened(view)
          await flushPending()
          expect(getLatest().pending).toBe(false)
          expect(getLatest().listings).toHaveLength(size + 1)
        },
        {
          n: 2,
          ceiling: { fs: 0, rpc: 0, sql: 0 },
          io,
          cleanup: ({ queryClient, getReopened }) => {
            const view = getReopened()
            if (view) {
              act(() => {
                view.unmount()
              })
            }
            queryClient.clear()
          }
        }
      )
    } finally {
      io.restore()
    }
  })
})
