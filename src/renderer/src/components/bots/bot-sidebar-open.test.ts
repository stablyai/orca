// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type * as BotHomeOpenModule from '@/lib/bot-home-open'
import type * as SharedBotChatOpenModule from '@/lib/agent-session/open/shared-bot-chat-open'
import type {
  SharedBotHostsState,
  SharedBotHostView
} from '../../../../shared/bots/shared-bot-hosts'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { STRUCTURED_AGENT_SESSION_REVEAL_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../shared/remote-runtime/protocol/protocol-version'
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
    openBotWorkspacePromises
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
vi.mock('sonner', () => ({ toast: { error: mocks.error } }))
vi.mock('./BotHoverNeedsYou', () => ({ revealBotHome: mocks.revealHome }))

import { openBotFromSidebar, openBotHomePanelFromSidebar } from './BotRow'
import { activeTabOf } from './bot-palette-open-focus'
import { openBotHomeTab, openBotWorkspace } from '@/lib/bot-catalog'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { registerNativeChatComposerReclaim } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'

const HOME_ID = 'bot-home-1'
const HOME_KEY = `folder:${HOME_ID}`
const OTHER_HOME_ID = 'bot-home-2'
const OTHER_HOME_KEY = `folder:${OTHER_HOME_ID}`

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

const OTHER_BOT: Bot = {
  ...BOT,
  id: 'bot-2',
  name: 'Beta',
  folder: 'beta',
  folderWorkspaceId: OTHER_HOME_ID,
  chatSessionId: 'beta-home-chat'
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

describe('bot sidebar and workspace open', () => {
  it('preserves a bot’s open non-Home chat when switching to another bot and back from the sidebar', async () => {
    mocks.rpc.mockImplementation(async () => ({}))
    useAppStore.setState({
      folderWorkspaces: [
        ...useAppStore.getState().folderWorkspaces,
        makeFolderWorkspace({
          id: OTHER_HOME_ID,
          name: 'Beta',
          projectGroupId: 'bots',
          folderPath: '/tmp/beta'
        })
      ],
      activeWorktreeId: HOME_KEY,
      activeView: 'terminal'
    })
    const homeTab = useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
      entityId: 'home-chat',
      label: 'Home',
      activate: false
    })
    const threadTab = useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
      entityId: 'slack-thread',
      label: 'Slack thread',
      activate: true
    })
    const betaTab = useAppStore.getState().createUnifiedTab(OTHER_HOME_KEY, 'agent-session', {
      entityId: 'beta-home-chat',
      label: 'Beta Home',
      activate: true
    })

    const homeReclaim = vi.fn()
    const threadReclaim = vi.fn()
    const unregisterHome = registerNativeChatComposerReclaim(homeTab.id, homeReclaim, null)
    const unregisterThread = registerNativeChatComposerReclaim(threadTab.id, threadReclaim, null)
    try {
      const priorThreadIntent = watchChatOpenIntent('local\0folder:bot-home-1\0old-thread')
      const onBetaOpened = vi.fn()
      openBotFromSidebar(OTHER_BOT, onBetaOpened)
      expect(priorThreadIntent.moved()).toBe(true)
      expect(useAppStore.getState().activeWorktreeId).toBe(OTHER_HOME_KEY)
      expect(useAppStore.getState().getActiveTab(OTHER_HOME_KEY)?.id).toBe(betaTab.id)
      await vi.waitFor(() => expect(onBetaOpened).toHaveBeenCalledOnce())

      const onAlphaOpened = vi.fn()
      openBotFromSidebar(BOT, onAlphaOpened)
      expect(useAppStore.getState().activeWorktreeId).toBe(HOME_KEY)
      expect(useAppStore.getState().getActiveTab(HOME_KEY)?.id).toBe(threadTab.id)
      expect(threadReclaim).toHaveBeenCalledOnce()
      expect(homeReclaim).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(onAlphaOpened).toHaveBeenCalledOnce())
      expect(mocks.rpc).not.toHaveBeenCalledWith(
        expect.anything(),
        'bots.chat.open',
        expect.anything()
      )
    } finally {
      unregisterHome()
      unregisterThread()
    }
  })

  it('targets the restored non-Home chat tab in Cmd+J even without or alongside terminal tabs', async () => {
    useAppStore.setState({
      folderWorkspaces: [
        ...useAppStore.getState().folderWorkspaces,
        makeFolderWorkspace({
          id: OTHER_HOME_ID,
          name: 'Beta',
          projectGroupId: 'bots',
          folderPath: '/tmp/beta'
        })
      ],
      activeWorktreeId: OTHER_HOME_KEY,
      activeView: 'terminal'
    })
    useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
      entityId: 'home-chat',
      label: 'Home',
      activate: false
    })
    const threadTab = useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
      entityId: 'slack-thread',
      label: 'Slack thread',
      activate: true
    })

    await expect(openBotWorkspace(BOT)).resolves.toBe(true)
    expect(activeTabOf(HOME_KEY)).toBe(threadTab.id)

    // Even when the bot workspace also has a remembered terminal tab id, Cmd+J must target the active unified chat tab.
    useAppStore.setState((state) => ({
      activeTabIdByWorktree: {
        ...state.activeTabIdByWorktree,
        [HOME_KEY]: 'terminal-entity-1'
      }
    }))
    expect(activeTabOf(HOME_KEY)).toBe(threadTab.id)
  })

  it('falls back to Home when the previously active non-Home chat no longer exists', async () => {
    mocks.rpc.mockImplementation(async () => ({}))
    useAppStore.setState({
      folderWorkspaces: [
        ...useAppStore.getState().folderWorkspaces,
        makeFolderWorkspace({
          id: OTHER_HOME_ID,
          name: 'Beta',
          projectGroupId: 'bots',
          folderPath: '/tmp/beta'
        })
      ],
      activeWorktreeId: OTHER_HOME_KEY,
      activeView: 'terminal'
    })
    const homeTab = useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
      entityId: 'home-chat',
      label: 'Home',
      activate: false
    })
    const goneThreadTab = useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
      entityId: 'gone-thread',
      label: 'Gone thread',
      activate: true
    })
    // Simulate the chat tab disappearing while away, leaving a stale activeTabId in the group.
    useAppStore.setState((state) => ({
      unifiedTabsByWorktree: {
        ...state.unifiedTabsByWorktree,
        [HOME_KEY]: (state.unifiedTabsByWorktree[HOME_KEY] ?? []).filter(
          (tab) => tab.id !== goneThreadTab.id
        )
      }
    }))

    await expect(openBotWorkspace(BOT)).resolves.toBe(true)
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME_KEY)
    expect(useAppStore.getState().getActiveTab(HOME_KEY)?.id).toBe(homeTab.id)
    expect(mocks.rpc).not.toHaveBeenCalledWith(
      expect.anything(),
      'bots.chat.open',
      expect.anything()
    )
  })

  it('reveals the Home panel while keeping the bot’s open non-Home chat', async () => {
    useAppStore.setState({ activeWorktreeId: HOME_KEY, activeView: 'terminal' })
    useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
      entityId: 'home-chat',
      label: 'Home',
      activate: false
    })
    const threadTab = useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
      entityId: 'slack-thread',
      label: 'Slack thread',
      activate: true
    })

    const onOpened = vi.fn()
    openBotHomePanelFromSidebar(BOT, onOpened)
    await vi.waitFor(() => expect(onOpened).toHaveBeenCalledOnce())

    expect(mocks.revealHome).toHaveBeenCalledOnce()
    expect(useAppStore.getState().getActiveTab(HOME_KEY)?.id).toBe(threadTab.id)
  })

  it('explicit Home open selects Home over a thread tab and sends clients-only local activation', async () => {
    const openChat = Promise.withResolvers<{ sessionId: string }>()
    mocks.rpc.mockImplementation(async (_host, method) => {
      if (method === 'bots.chat.open') {
        return openChat.promise
      }
      if (method === 'bots.list') {
        return { bots: [BOT] }
      }
      return {}
    })

    useAppStore.setState({ activeWorktreeId: HOME_KEY, activeView: 'terminal' })
    const homeTab = useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
      entityId: 'home-chat',
      label: 'Home',
      activate: false
    })
    const threadTab = useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
      entityId: 'slack-thread',
      label: 'Slack thread',
      activate: true
    })
    expect(useAppStore.getState().getActiveTab(HOME_KEY)?.id).toBe(threadTab.id)

    const opening = openBotHomeTab(BOT)
    expect(useAppStore.getState().getActiveTab(HOME_KEY)?.id).toBe(homeTab.id)

    openChat.resolve({ sessionId: 'home-chat' })
    await expect(opening).resolves.toBe(true)

    expect(useAppStore.getState().getActiveTab(HOME_KEY)?.id).toBe(homeTab.id)
    expect(mocks.rpc).toHaveBeenCalledWith({ kind: 'local' }, 'session.tabs.activate', {
      worktree: `id:${HOME_KEY}`,
      tabId: 'agent-session:home-chat',
      navigation: 'clients'
    })
  })

  it('does not call onOpened or reveal Home when the bot workspace is unavailable', async () => {
    useAppStore.setState({ folderWorkspaces: [] })
    mocks.rpc.mockImplementation(async (_host, method) => {
      if (method === 'bots.chat.open') {
        return { sessionId: 'home-chat' }
      }
      if (method === 'bots.list') {
        return { bots: [BOT] }
      }
      return {}
    })

    const onOpened = vi.fn()
    openBotHomePanelFromSidebar(BOT, onOpened)
    await flushMicrotasks()

    expect(onOpened).not.toHaveBeenCalled()
    expect(mocks.revealHome).not.toHaveBeenCalled()
  })

  it('cancels an in-flight thread open and yields if a newer tab or Home open wins while awaiting', async () => {
    const firstOpenChat = Promise.withResolvers<{ sessionId: string }>()
    mocks.rpc.mockImplementation(async (_host, method) => {
      if (method === 'bots.chat.open') {
        return firstOpenChat.promise
      }
      if (method === 'bots.list') {
        return { bots: [BOT] }
      }
      return {}
    })

    useAppStore.setState({ activeWorktreeId: HOME_KEY, activeView: 'terminal' })
    useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
      entityId: 'home-chat',
      label: 'Home',
      activate: false
    })
    useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
      entityId: 'side-chat',
      label: 'Side chat',
      activate: true
    })
    const newerThreadTab = useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
      entityId: 'thread-b',
      label: 'Thread B',
      activate: false
    })

    const priorThreadIntent = watchChatOpenIntent('local\0folder:bot-home-1\0old-thread')
    const homeOpen = openBotHomeTab(BOT)
    // Starting Home open immediately supersedes any pending thread open.
    expect(priorThreadIntent.moved()).toBe(true)

    // User picks another tab in the same workspace before bots.chat.open resolves.
    useAppStore.getState().activateTab(newerThreadTab.id, { worktreeId: HOME_KEY })
    firstOpenChat.resolve({ sessionId: 'home-chat' })

    await expect(homeOpen).resolves.toBe(false)
    expect(useAppStore.getState().getActiveTab(HOME_KEY)?.entityId).toBe('thread-b')
  })

  it('awaits fallback host activation when Home tab is not yet in this window', async () => {
    const hostActivate = Promise.withResolvers<unknown>()
    mocks.rpc.mockImplementation(async (_host, method) => {
      if (method === 'bots.chat.open') {
        return { sessionId: 'home-chat' }
      }
      if (method === 'bots.list') {
        return { bots: [BOT] }
      }
      if (method === 'session.tabs.activate') {
        return hostActivate.promise
      }
      return {}
    })

    const onOpened = vi.fn()
    openBotFromSidebar(BOT, onOpened)

    await vi.waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith({ kind: 'local' }, 'session.tabs.activate', {
        worktree: `id:${HOME_KEY}`,
        tabId: 'agent-session:home-chat'
      })
    )
    expect(onOpened).not.toHaveBeenCalled()

    hostActivate.resolve({})
    await vi.waitFor(() => expect(onOpened).toHaveBeenCalledOnce())
  })

  it('still runs onOpened and reveals Home after fallback host activation when opened from Activity view', async () => {
    const hostActivate = Promise.withResolvers<unknown>()
    mocks.rpc.mockImplementation(async (_host, method) => {
      if (method === 'bots.chat.open') {
        return { sessionId: 'home-chat' }
      }
      if (method === 'bots.list') {
        return { bots: [BOT] }
      }
      if (method === 'session.tabs.activate') {
        return hostActivate.promise
      }
      return {}
    })

    useAppStore.setState({ activeView: 'activity', activeWorktreeId: null })
    const onOpened = vi.fn()
    openBotHomePanelFromSidebar(BOT, onOpened)

    await vi.waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith({ kind: 'local' }, 'session.tabs.activate', {
        worktree: `id:${HOME_KEY}`,
        tabId: 'agent-session:home-chat'
      })
    )
    expect(useAppStore.getState().activeView).toBe('terminal')
    expect(onOpened).not.toHaveBeenCalled()

    hostActivate.resolve({})
    await vi.waitFor(() => expect(onOpened).toHaveBeenCalledOnce())
    expect(mocks.revealHome).toHaveBeenCalledOnce()
  })

  it('does not falsely supersede when bot.chatSessionId is null and host focuses the new Home tab before activation resolves', async () => {
    const newBot: Bot = { ...BOT, chatSessionId: null }
    const hostActivate = Promise.withResolvers<unknown>()
    mocks.rpc.mockImplementation(async (_host, method) => {
      if (method === 'bots.chat.open') {
        return { sessionId: 'created-home-chat' }
      }
      if (method === 'bots.list') {
        return { bots: [{ ...newBot, chatSessionId: 'created-home-chat' }] }
      }
      if (method === 'session.tabs.activate') {
        return hostActivate.promise
      }
      return {}
    })

    useAppStore.setState({ activeWorktreeId: HOME_KEY, activeView: 'terminal' })
    useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
      entityId: 'side-chat',
      label: 'Side chat',
      activate: true
    })

    const opening = openBotHomeTab(newBot)

    await vi.waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith({ kind: 'local' }, 'session.tabs.activate', {
        worktree: `id:${HOME_KEY}`,
        tabId: 'agent-session:created-home-chat'
      })
    )
    // Simulate host tab sync focusing the newly created Home tab while activation is still in flight.
    useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
      entityId: 'created-home-chat',
      label: 'Home',
      activate: true
    })

    hostActivate.resolve({})
    await expect(opening).resolves.toBe(true)
    expect(useAppStore.getState().getActiveTab(HOME_KEY)?.entityId).toBe('created-home-chat')
  })

  it('switches to the bot workspace and cached Home tab immediately on explicit Home open, and yields to a newer tab pick', async () => {
    const openChat = Promise.withResolvers<{ sessionId: string }>()
    mocks.rpc.mockImplementation(async (_host, method) => {
      if (method === 'bots.chat.open') {
        return openChat.promise
      }
      if (method === 'bots.list') {
        return { bots: [BOT] }
      }
      return {}
    })

    useAppStore.setState({
      folderWorkspaces: [
        ...useAppStore.getState().folderWorkspaces,
        makeFolderWorkspace({
          id: 'other-ws',
          name: 'Other',
          projectGroupId: 'bots',
          folderPath: '/tmp/other'
        })
      ],
      activeWorktreeId: 'folder:other-ws',
      activeView: 'terminal'
    })
    const homeTab = useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
      entityId: 'home-chat',
      label: 'Home',
      activate: false
    })
    const threadTab = useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
      entityId: 'slack-thread',
      label: 'Slack thread',
      activate: true
    })

    const opening = openBotHomeTab(BOT)

    // Page and known Home tab switch synchronously without waiting on bots.chat.open.
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME_KEY)
    expect(useAppStore.getState().getActiveTab(HOME_KEY)?.id).toBe(homeTab.id)

    // Picking another tab while bots.chat.open is still pending must not be overwritten.
    useAppStore.getState().activateTab(threadTab.id, { worktreeId: HOME_KEY })
    openChat.resolve({ sessionId: 'home-chat' })
    await expect(opening).resolves.toBe(false)

    expect(useAppStore.getState().getActiveTab(HOME_KEY)?.id).toBe(threadTab.id)
  })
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
        }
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
})
