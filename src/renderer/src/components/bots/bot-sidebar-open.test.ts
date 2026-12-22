// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type * as BotHomeOpenModule from '@/lib/bot-home-open'
import type * as SharedBotChatOpenModule from '@/lib/agent-session/open/shared-bot-chat-open'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { endSharedBotPendingOpen } from '@/lib/shared-bot-pending-open'
import { receiveReviewOpen } from '@/lib/workspace/ownership/review-bot-open'
import type { BotOpenRequest } from '../../../../shared/window-ownership/bot-open-request'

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
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'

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
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  mocks.openSharedBotChat.mockReset()
  mocks.openBotWorkspacePromises.length = 0
  clearRuntimeCompatibilityCache()
  useAppStore.setState(useAppStore.getInitialState(), true)
  seedHomeWorkspace()
})

afterEach(() => {
  // Cancel any focus request still waiting for a composer before happy-dom removes the document.
  document.dispatchEvent(new Event('pointerdown'))
  endSharedBotPendingOpen()
  clearRuntimeCompatibilityCache()
})

describe('bot sidebar and workspace open', () => {
  it.each([null, 'home-chat'])(
    'settles a numbered Home request after ownership changes during lookup (%s)',
    async (sessionId) => {
      const bot = { ...BOT, chatSessionId: null }
      const lookup = Promise.withResolvers<{ sessionId: string }>()
      mocks.rpc.mockImplementation(async (_host, method) => {
        if (method === 'bots.chat.open') {
          return lookup.promise
        }
        return method === 'bots.list' ? { bots: [bot] } : {}
      })
      const previousApi = window.api
      const select = vi.fn().mockResolvedValue(true)
      Object.defineProperty(window, 'api', {
        configurable: true,
        value: { ...previousApi, ownership: { select } }
      })
      try {
        useAppStore.setState({ activeWorktreeId: HOME_KEY, activeView: 'terminal' })
        const home = useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
          entityId: 'home-chat',
          label: 'Home',
          activate: false
        })
        const thread = useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
          entityId: 'thread',
          label: 'Thread',
          activate: true
        })
        setWindowOwnershipSnapshot(
          {
            claims: [],
            ownerByWorkspace: { [workspaceIdentityOf('local', HOME_KEY)]: 'bot-win-1' }
          },
          { hydrated: true }
        )
        const opening = openBotHomeTab(bot, { requireHome: true })
        if (sessionId) {
          setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
          lookup.resolve({ sessionId })
        } else {
          lookup.reject(new Error('Home is unavailable'))
        }
        await expect(opening).resolves.toBe(sessionId !== null)
        expect(useAppStore.getState().getActiveTab(HOME_KEY)?.id).toBe(
          sessionId ? home.id : thread.id
        )
        expect(select).not.toHaveBeenCalled()
      } finally {
        Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
      }
    }
  )

  it.each(['opened', 'failed', 'superseded'])(
    'settles numbered Home from owner activation or cancellation (%s)',
    async (outcome) => {
      const bot = { ...BOT, chatSessionId: null }
      const lookup = Promise.withResolvers<{ sessionId: string }>()
      mocks.rpc.mockImplementation(async (_host, method) =>
        method === 'bots.chat.open' ? lookup.promise : { bots: [bot] }
      )
      const previousApi = window.api
      const delivered = Promise.withResolvers<BotOpenRequest>()
      const openBot = vi.fn(async (request: BotOpenRequest) => {
        delivered.resolve(request)
        return { ok: true }
      })
      Object.defineProperty(window, 'api', {
        configurable: true,
        value: { ...previousApi, ownership: { openBot } }
      })
      try {
        useAppStore.setState({ activeWorktreeId: HOME_KEY, activeView: 'terminal' })
        setWindowOwnershipSnapshot(
          {
            claims: [],
            ownerByWorkspace: { [workspaceIdentityOf('local', HOME_KEY)]: 'bot-win-1' }
          },
          { hydrated: true }
        )
        const opening = openBotHomeTab(bot, { requireHome: true })
        lookup.resolve({ sessionId: 'home-chat' })
        const request = await delivered.promise
        expect(request.reviewId).toBeTruthy()
        const activation = Promise.withResolvers<boolean>()
        const ownerStarted = Promise.withResolvers<undefined>()
        const owner = receiveReviewOpen(request.reviewId!, (signal) => {
          ownerStarted.resolve(undefined)
          return activation.promise.then((opened) => opened && !signal.aborted)
        })
        await ownerStarted.promise
        if (outcome === 'superseded') {
          useAppStore.setState({ activeWorktreeId: OTHER_HOME_KEY })
        } else {
          activation.resolve(outcome === 'opened')
        }
        await expect(opening).resolves.toBe(outcome === 'opened')
        await owner
        if (outcome === 'superseded') {
          expect(useAppStore.getState().activeWorktreeId).toBe(OTHER_HOME_KEY)
        }
      } finally {
        Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
      }
    }
  )

  it('cancels a routed numbered Home when the sender picks another tab', async () => {
    const previousApi = window.api
    const delivered = Promise.withResolvers<BotOpenRequest>()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        ...previousApi,
        ownership: {
          openBot: async (request: BotOpenRequest) => {
            delivered.resolve(request)
            return { ok: true }
          }
        }
      }
    })
    try {
      useAppStore.setState({ activeWorktreeId: HOME_KEY, activeView: 'terminal' })
      useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
        entityId: 'thread-1',
        label: 'Thread 1',
        activate: true
      })
      const newerTab = useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
        entityId: 'thread-2',
        label: 'Thread 2',
        activate: false
      })
      setWindowOwnershipSnapshot(
        {
          claims: [],
          ownerByWorkspace: { [workspaceIdentityOf('local', HOME_KEY)]: 'bot-win-1' }
        },
        { hydrated: true }
      )
      const opening = openBotHomeTab(BOT, { requireHome: true })
      const request = await delivered.promise
      const activation = Promise.withResolvers<boolean>()
      const ownerStarted = Promise.withResolvers<void>()
      const owner = receiveReviewOpen(request.reviewId!, (signal) => {
        ownerStarted.resolve()
        return activation.promise.then((opened) => opened && !signal.aborted)
      })
      await ownerStarted.promise
      useAppStore.getState().activateTab(newerTab.id, { worktreeId: HOME_KEY })
      activation.resolve(true)
      await expect(opening).resolves.toBe(false)
      await owner
      expect(useAppStore.getState().getActiveTab(HOME_KEY)?.id).toBe(newerTab.id)
    } finally {
      Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
    }
  })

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

  it('explicit Home open selects Home over a thread tab and sends caller-only local activation', async () => {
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
      navigation: 'caller'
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

  it.each(['home', 'side', 'uncached', 'superseded'] as const)(
    'only completes numbered Home on a confirmed cached tab when lookup fails (%s)',
    async (surface) => {
      const staleBot = { ...BOT, chatSessionId: null }
      const lookup = Promise.withResolvers<never>()
      mocks.rpc.mockImplementation(async (_host, method) =>
        method === 'bots.chat.open' ? lookup.promise : {}
      )
      publishBots([BOT])
      try {
        if (surface === 'uncached') {
          useAppStore.setState({ folderWorkspaces: [] })
        } else {
          useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
            entityId: 'home-chat',
            label: 'Home',
            activate: surface !== 'side'
          })
          if (surface === 'side') {
            useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
              entityId: 'side-chat',
              label: 'Home',
              activate: true
            })
          }
        }
        const opening = openBotHomeTab(staleBot, { requireHome: true })
        if (surface === 'superseded') {
          useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
            entityId: 'newer-chat',
            label: 'Newer chat',
            activate: true
          })
        }
        lookup.reject(new Error('Home lookup unavailable'))
        await expect(opening).resolves.toBe(surface === 'home')
        if (surface === 'superseded') {
          expect(useAppStore.getState().getActiveTab(HOME_KEY)?.entityId).toBe('newer-chat')
        }
      } finally {
        publishBots([])
      }
    }
  )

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

  it('reopens the owning window’s last chat instead of jumping to a popped-out Home tab window', async () => {
    const select = vi.fn().mockResolvedValue(true)
    const openBot = vi.fn().mockResolvedValue(true)
    const previousApi = window.api
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ...previousApi, ownership: { select, openBot } }
    })
    try {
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
        activate: true
      })
      const threadTab = useAppStore.getState().createUnifiedTabInSplit(
        HOME_KEY,
        'agent-session',
        { sourceGroupId: homeTab.groupId, splitDirection: 'right' },
        {
          entityId: 'slack-thread',
          label: 'Slack thread',
          activate: true
        }
      )
      expect(threadTab).not.toBeNull()
      // Leave activeGroupId pointing at the popped-out Home group to ensure local tab selection still wins.
      useAppStore.getState().focusGroup(HOME_KEY, homeTab.groupId)
      setWindowOwnershipSnapshot(
        {
          claims: [
            {
              windowKey: 'tab-win-1',
              windowNumber: 2,
              claims: [
                {
                  kind: 'group',
                  hostId: 'local',
                  workspaceKey: HOME_KEY,
                  groupId: homeTab.groupId
                }
              ]
            }
          ],
          ownerByWorkspace: {},
          splitByWorkspace: {
            [workspaceIdentityOf('local', HOME_KEY)]: [
              {
                windowKey: 'tab-win-1',
                tabIds: [homeTab.id],
                agentSessionIds: ['home-chat']
              }
            ]
          }
        },
        { hydrated: true }
      )

      const onOpened = vi.fn()
      openBotFromSidebar(BOT, onOpened)
      await vi.waitFor(() => expect(onOpened).toHaveBeenCalledOnce())

      expect(useAppStore.getState().activeWorktreeId).toBe(HOME_KEY)
      expect(useAppStore.getState().getActiveTab(HOME_KEY)?.id).toBe(threadTab!.id)
      expect(openBot).not.toHaveBeenCalled()
      expect(select).not.toHaveBeenCalled()
      expect(mocks.rpc).not.toHaveBeenCalledWith(
        expect.anything(),
        'bots.chat.open',
        expect.anything()
      )
    } finally {
      Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
    }
  })

  it('routes collapsed avatar and Cmd+J bot workspace opens to a popped-out bot window without forcing Home', async () => {
    const select = vi.fn().mockResolvedValue(true)
    const openBot = vi.fn().mockResolvedValue(true)
    const previousApi = window.api
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ...previousApi, ownership: { select, openBot } }
    })
    try {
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
      setWindowOwnershipSnapshot(
        {
          claims: [
            {
              windowKey: 'bot-win-1',
              windowNumber: 2,
              claims: [
                {
                  kind: 'bot',
                  hostId: 'local',
                  homeWorkspaceKey: HOME_KEY,
                  botId: BOT.id
                }
              ]
            }
          ],
          ownerByWorkspace: {
            [workspaceIdentityOf('local', HOME_KEY)]: 'bot-win-1'
          }
        },
        { hydrated: true }
      )

      await expect(openBotWorkspace(BOT)).resolves.toBe(true)

      expect(select).toHaveBeenCalledExactlyOnceWith(
        { hostId: 'local', workspaceKey: HOME_KEY },
        { focus: true }
      )
      expect(openBot).not.toHaveBeenCalled()
      expect(useAppStore.getState().activeWorktreeId).toBe(OTHER_HOME_KEY)
      expect(mocks.rpc).not.toHaveBeenCalledWith(
        expect.anything(),
        'bots.chat.open',
        expect.anything()
      )
    } finally {
      Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
    }
  })
})
