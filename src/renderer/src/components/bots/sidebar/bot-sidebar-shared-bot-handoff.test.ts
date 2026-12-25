// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type * as BotHomeOpenModule from '@/lib/bot-home-open'
import type * as LazyWithRetryModule from '@/app-shell/startup/lazy-with-retry'
import type * as SharedBotChatOpenModule from '@/lib/agent-session/open/shared-bot-chat-open'
import type {
  SharedBotHostsState,
  SharedBotHostView
} from '../../../../../shared/bots/shared-with-me/shared-bot-hosts'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { STRUCTURED_AGENT_SESSION_REVEAL_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { publishBots, readHostBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { installBotHostListing } from '@/lib/bot-host-listing'
import { endSharedBotPendingOpen, readSharedBotPendingOpen } from '@/lib/shared-bot-pending-open'

const mocks = vi.hoisted(() => {
  const openBotWorkspacePromises: Promise<boolean>[] = []
  return {
    rpc: vi.fn<(host: unknown, method: string, params?: unknown) => Promise<unknown>>(),
    error: vi.fn(),
    revealHome: vi.fn(),
    openSharedBotChat: vi.fn(),
    openBotWorkspacePromises,
    openerLoad: { waiting: false, until: Promise.resolve() },
    dialHeldNow: vi.fn(async () => {})
  }
})

vi.mock('@/lib/bot-home-open', async (importOriginal) => {
  const actual = await importOriginal<typeof BotHomeOpenModule>()
  return {
    ...actual,
    openBotWorkspace: (...args: Parameters<typeof actual.openBotWorkspace>) => {
      const opening = actual.openBotWorkspace(...args)
      mocks.openBotWorkspacePromises.push(opening)
      return opening
    }
  }
})

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (host: unknown, method: string, params?: unknown) =>
    mocks.rpc(host, method, params),
  callRuntimeRpcResponse: async (host: unknown, method: string, params?: unknown) => ({
    id: 'rpc-1',
    ok: true as const,
    result: await mocks.rpc(host, method, params)
  })
}))
vi.mock('@/lib/agent-session/open/shared-bot-chat-open', async (importOriginal) => {
  const actual = await importOriginal<typeof SharedBotChatOpenModule>()
  return {
    ...actual,
    openSharedBotChat: (...args: Parameters<typeof actual.openSharedBotChat>) => {
      mocks.openSharedBotChat(...args)
      return actual.openSharedBotChat(...args)
    }
  }
})
vi.mock('@/app-shell/startup/lazy-with-retry', async (importOriginal) => {
  const actual = await importOriginal<typeof LazyWithRetryModule>()
  const loadChunkWithRetry: typeof actual.loadChunkWithRetry = async (factory, options) => {
    if (options?.reloadKey === 'shared-bot-chat-open') {
      mocks.openerLoad.waiting = true
      await mocks.openerLoad.until
    }
    return actual.loadChunkWithRetry(factory, options)
  }
  return { ...actual, loadChunkWithRetry }
})
vi.mock('sonner', () => ({ toast: { error: mocks.error } }))
vi.mock('../needs-you/BotHoverNeedsYou', () => ({ revealBotHome: mocks.revealHome }))

import { openBotFromSidebar } from './rows/BotRow'
import { openBotHomeTab } from '@/lib/bot-home-open'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'

const HOME_ID = 'bot-home-1'
const HOME_KEY = `folder:${HOME_ID}`
const OTHER_HOME_ID = 'bot-home-2'

const BOT: Bot = {
  id: 'bot-1',
  name: 'Alpha',
  hostId: 'local',
  folder: 'alpha',
  folderWorkspaceId: HOME_ID,
  agent: 'claude',
  avatar: null,
  paused: false,
  createdAt: 1,
  updatedAt: 1,
  notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'home-chat'
}

function seedHomeWorkspace(): void {
  useAppStore.setState({
    folderWorkspaces: [
      makeFolderWorkspace({
        id: HOME_ID,
        name: 'Alpha',
        projectGroupId: 'bots',
        folderPath: '/tmp/alpha'
      })
    ],
    fetchFolderWorkspaces: async () => {}
  })
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

beforeEach(() => {
  mocks.rpc.mockReset()
  mocks.error.mockReset()
  mocks.revealHome.mockReset()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  mocks.openSharedBotChat.mockReset()
  mocks.openBotWorkspacePromises.length = 0
  clearRuntimeCompatibilityCache()
  useAppStore.setState(useAppStore.getInitialState(), true)
  seedHomeWorkspace()
})

afterEach(() => {
  endSharedBotPendingOpen()
  clearRuntimeCompatibilityCache()
})

describe('connecting shared bot placeholder hand-off', () => {
  const SHARED_ENV_ID = 'shared-env-1'
  const SHARED_HOST = toRuntimeExecutionHostId(SHARED_ENV_ID)
  const SHARED_HOME_ID = 'shared-home-1'
  const SHARED_HOME_KEY = `folder:${SHARED_HOME_ID}`
  const SHARED_SESSION_ID = 'shared-home-chat-1'
  const LIST_META = { threadReplies: false, webhooks: undefined }

  const acceptedShare: SharedBotHostView = {
    environmentId: SHARED_ENV_ID,
    shareId: 'share-1',
    botId: 'shared-bot-1',
    botName: 'Nova',
    ownerName: 'Alex Chen',
    link: 'unpaired',
    accepting: true,
    placedAt: 10_000,
    agentCard: { mascot: 'H1' },
    holds: false,
    held: []
  }

  const hostSharedBot: Bot = {
    ...BOT,
    id: 'shared-bot-1',
    name: 'Nova',
    folder: 'nova',
    folderWorkspaceId: SHARED_HOME_ID,
    chatSessionId: null
  }

  let publishHosts: (state: SharedBotHostsState) => void = () => {}
  const stops: (() => void)[] = []

  beforeEach(async () => {
    const saved = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      get length() {
        return saved.size
      },
      key: (index: number) => [...saved.keys()][index] ?? null,
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key)
    })
    Reflect.set(window, 'api', {
      sharedBotHosts: {
        list: async () => ({ hosts: [], sharing: true, requests: [] }),
        onChanged: (listener: typeof publishHosts) => {
          publishHosts = listener
          return () => {}
        },
        dialHeldNow: mocks.dialHeldNow
      },
      runtimeEnvironments: {
        call: async ({ method }: { method: string }) => {
          if (method === 'status.get') {
            return {
              id: 'status-1',
              ok: true,
              result: {
                protocolVersion: RUNTIME_PROTOCOL_VERSION,
                runtimeId: 'runtime-shared-1',
                capabilities: [STRUCTURED_AGENT_SESSION_REVEAL_RUNTIME_CAPABILITY]
              }
            }
          }
          return { id: 'env-1', ok: true, result: {} }
        }
      }
    })
    stops.push(installSharedBotHostCatalog())
    await flushMicrotasks()
    stops.push(
      installBotHostListing(
        {
          getState: () => ({
            runtimeEnvironments: [],
            runtimeEnvironmentCatalogHydrated: true,
            folderWorkspaces: useAppStore.getState().folderWorkspaces,
            runtimeStatusByEnvironmentId: new Map()
          }),
          subscribe: () => () => {}
        },
        false
      )
    )
    useAppStore.setState({
      folderWorkspaces: [
        ...useAppStore.getState().folderWorkspaces,
        makeFolderWorkspace({
          id: OTHER_HOME_ID,
          name: 'Beta',
          projectGroupId: 'bots',
          folderPath: '/tmp/beta'
        }),
        makeFolderWorkspace({
          id: SHARED_HOME_ID,
          name: 'Nova',
          projectGroupId: 'bots',
          folderPath: '/tmp/nova',
          executionHostId: SHARED_HOST
        })
      ],
      activeWorktreeId: HOME_KEY,
      activeView: 'terminal'
    })
  })

  afterEach(() => {
    endSharedBotPendingOpen()
    stops.splice(0).forEach((stop) => stop())
    setBotHostListing({
      hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
      updateNeeded: []
    })
    publishBots([], LIST_META)
    Reflect.deleteProperty(window, 'api')
    vi.unstubAllGlobals()
  })

  const SECOND_ENV_ID = 'shared-env-2'
  const SECOND_HOST = toRuntimeExecutionHostId(SECOND_ENV_ID)
  const secondAcceptedShare: SharedBotHostView = {
    ...acceptedShare,
    environmentId: SECOND_ENV_ID,
    shareId: 'share-2',
    botId: 'shared-bot-2',
    botName: 'Vega',
    ownerName: 'Sam Patel',
    placedAt: 10_001
  }

  function mockSharedBotRpc(openChat?: Promise<{ sessionId: string }>): void {
    mocks.rpc.mockImplementation(async (_host, method) => {
      if (method === 'bots.chat.open') {
        return openChat ?? { sessionId: SHARED_SESSION_ID }
      }
      if (method === 'bots.list') {
        return { bots: [hostSharedBot] }
      }
      if (method === 'orchestration.partyLocation') {
        return {
          location: {
            kind: 'chat',
            sessionId: SHARED_SESSION_ID,
            worktreeId: SHARED_HOME_KEY
          }
        }
      }
      if (method === 'agentSession.reveal') {
        useAppStore.getState().createUnifiedTab(SHARED_HOME_KEY, 'agent-session', {
          entityId: SHARED_SESSION_ID,
          label: 'Home',
          activate: false
        })
        return {
          ok: true,
          sessionId: SHARED_SESSION_ID,
          workspaceId: SHARED_HOME_KEY,
          agent: 'claude'
        }
      }
      if (method === 'session.tabs.list') {
        return { worktree: SHARED_HOME_KEY, tabs: [] }
      }
      return {}
    })
  }

  it('asks its computer for a dial now when the opened agent is still connecting', () => {
    publishHosts({ hosts: [acceptedShare], sharing: true, requests: [] })
    mocks.dialHeldNow.mockClear()
    expect(openBotFromSidebar(readHostBots(SHARED_HOST)[0], vi.fn())).toBe(true)
    expect(readSharedBotPendingOpen()).not.toBeNull()
    expect(mocks.dialHeldNow.mock.calls).toEqual([[{ environmentId: SHARED_ENV_ID }]])
  })

  it('opens the shared bot Home chat when its folder is already in the catalog with 0 tabs', async () => {
    mockSharedBotRpc()

    publishHosts({ hosts: [acceptedShare], sharing: true, requests: [] })
    const placeholder = readHostBots(SHARED_HOST)[0]
    expect(placeholder).toBeDefined()
    expect(useAppStore.getState().unifiedTabsByWorktree[SHARED_HOME_KEY] ?? []).toHaveLength(0)

    const onOpened = vi.fn()
    openBotFromSidebar(placeholder, onOpened)

    publishHosts({
      hosts: [{ ...acceptedShare, link: 'live', accepting: false }],
      sharing: true,
      requests: []
    })
    publishBots([hostSharedBot], LIST_META, SHARED_HOST)

    await vi.waitFor(() => expect(mocks.openSharedBotChat).toHaveBeenCalledOnce())
    await vi.waitFor(() => {
      expect(useAppStore.getState().unifiedTabsByWorktree[SHARED_HOME_KEY]).toHaveLength(1)
    })
    expect(useAppStore.getState().activeWorktreeId).toBe(SHARED_HOME_KEY)
    expect(useAppStore.getState().getActiveTab(SHARED_HOME_KEY)?.entityId).toBe(SHARED_SESSION_ID)
  })

  it('aborts the handed-off open when a new pending open for another shared bot starts mid-flight', async () => {
    const openChat = Promise.withResolvers<{ sessionId: string }>()
    mockSharedBotRpc(openChat.promise)

    publishHosts({ hosts: [acceptedShare, secondAcceptedShare], sharing: true, requests: [] })
    openBotFromSidebar(readHostBots(SHARED_HOST)[0], vi.fn())

    publishHosts({
      hosts: [{ ...acceptedShare, link: 'live', accepting: false }, secondAcceptedShare],
      sharing: true,
      requests: []
    })
    publishBots([hostSharedBot], LIST_META, SHARED_HOST)

    await vi.waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith(
        { kind: 'environment', environmentId: SHARED_ENV_ID },
        'bots.chat.open',
        { botId: 'shared-bot-1' }
      )
    )
    const opening = mocks.openBotWorkspacePromises.at(-1)
    expect(opening).toBeDefined()
    expect(useAppStore.getState().activeWorktreeId).toBe(SHARED_HOME_KEY)
    expect(readSharedBotPendingOpen()).toBeNull()

    // Clicking another connecting shared bot creates a new pending open without changing activeWorktreeId.
    const secondPlaceholder = readHostBots(SECOND_HOST)[0]
    expect(secondPlaceholder).toBeDefined()
    openBotFromSidebar(secondPlaceholder, vi.fn())
    expect(readSharedBotPendingOpen()).toEqual({ hostId: SECOND_HOST, botId: 'shared-bot-2' })
    expect(useAppStore.getState().activeWorktreeId).toBe(SHARED_HOME_KEY)

    openChat.resolve({ sessionId: SHARED_SESSION_ID })
    await expect(opening).resolves.toBe(false)

    expect(mocks.openSharedBotChat).not.toHaveBeenCalled()
    expect(useAppStore.getState().unifiedTabsByWorktree[SHARED_HOME_KEY] ?? []).toHaveLength(0)
    expect(readSharedBotPendingOpen()).toEqual({ hostId: SECOND_HOST, botId: 'shared-bot-2' })
  })

  it('stays aborted when a competing connecting shared bot goes offline before the first open resolves', async () => {
    const openChat = Promise.withResolvers<{ sessionId: string }>()
    mockSharedBotRpc(openChat.promise)

    publishHosts({ hosts: [acceptedShare, secondAcceptedShare], sharing: true, requests: [] })
    openBotFromSidebar(readHostBots(SHARED_HOST)[0], vi.fn())

    publishHosts({
      hosts: [{ ...acceptedShare, link: 'live', accepting: false }, secondAcceptedShare],
      sharing: true,
      requests: []
    })
    publishBots([hostSharedBot], LIST_META, SHARED_HOST)

    await vi.waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith(
        { kind: 'environment', environmentId: SHARED_ENV_ID },
        'bots.chat.open',
        { botId: 'shared-bot-1' }
      )
    )
    const opening = mocks.openBotWorkspacePromises.at(-1)
    expect(opening).toBeDefined()

    // User clicks connecting bot B while bot A's hand-off is in flight.
    const secondPlaceholder = readHostBots(SECOND_HOST)[0]
    expect(secondPlaceholder).toBeDefined()
    openBotFromSidebar(secondPlaceholder, vi.fn())
    expect(readSharedBotPendingOpen()).toEqual({ hostId: SECOND_HOST, botId: 'shared-bot-2' })

    // Bot B goes offline before bot A's chat open resolves, clearing pending back to null.
    publishHosts({
      hosts: [
        { ...acceptedShare, link: 'live', accepting: false },
        { ...secondAcceptedShare, link: 'offline', accepting: false }
      ],
      sharing: true,
      requests: []
    })
    expect(readSharedBotPendingOpen()).toBeNull()

    openChat.resolve({ sessionId: SHARED_SESSION_ID })
    await expect(opening).resolves.toBe(false)

    expect(mocks.openSharedBotChat).not.toHaveBeenCalled()
    expect(useAppStore.getState().unifiedTabsByWorktree[SHARED_HOME_KEY] ?? []).toHaveLength(0)
  })

  it('keeps the chat picked while the Home opener was still loading', async () => {
    mockSharedBotRpc()
    publishHosts({
      hosts: [{ ...acceptedShare, link: 'live', accepting: false }],
      sharing: true,
      requests: []
    })
    publishBots([hostSharedBot], LIST_META, SHARED_HOST)
    const load = Promise.withResolvers<void>()
    mocks.openerLoad.waiting = false
    mocks.openerLoad.until = load.promise

    const opening = openBotHomeTab(readHostBots(SHARED_HOST)[0]!)
    await vi.waitFor(() => expect(mocks.openerLoad.waiting).toBe(true))
    useAppStore.getState().createUnifiedTab(SHARED_HOME_KEY, 'agent-session', {
      entityId: 'picked-thread',
      label: 'Picked',
      activate: true
    })
    load.resolve()

    await expect(opening).resolves.toBe(false)
    expect(useAppStore.getState().getActiveTab(SHARED_HOME_KEY)?.entityId).toBe('picked-thread')
  })
})
