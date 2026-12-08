import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'

const mocks = vi.hoisted(() => ({
  rpc: vi.fn<(host: unknown, method: string, params?: unknown) => Promise<unknown>>(),
  error: vi.fn(),
  revealHome: vi.fn()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (host: unknown, method: string, params?: unknown) =>
    mocks.rpc(host, method, params)
}))
vi.mock('sonner', () => ({ toast: { error: mocks.error } }))
vi.mock('./BotHoverNeedsYou', () => ({ revealBotHome: mocks.revealHome }))

import { openBotFromSidebar, openBotHomePanelFromSidebar } from './bot-sidebar-open'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'

const HOME_ID = 'bot-home-1'
const HOME_KEY = `folder:${HOME_ID}`

const BOT = {
  id: 'bot-1',
  name: 'Alpha',
  hostId: 'local',
  folder: 'alpha',
  folderWorkspaceId: HOME_ID,
  agent: 'claude',
  paused: false,
  createdAt: 1,
  updatedAt: 1,
  notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'home-chat'
} as unknown as Bot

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
  useAppStore.setState(useAppStore.getInitialState(), true)
  seedHomeWorkspace()
})

describe('bot sidebar Home open', () => {
  it('selects the Home chat over a stale thread tab and waits before revealing Home panel', async () => {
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

    const onOpened = vi.fn()
    openBotHomePanelFromSidebar(BOT, onOpened)

    await flushMicrotasks()
    expect(onOpened).not.toHaveBeenCalled()
    expect(mocks.revealHome).not.toHaveBeenCalled()

    openChat.resolve({ sessionId: 'home-chat' })
    await vi.waitFor(() => expect(onOpened).toHaveBeenCalledOnce())

    expect(mocks.revealHome).toHaveBeenCalledOnce()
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
})
