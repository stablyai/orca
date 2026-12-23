// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { endSharedBotPendingOpen } from '@/lib/shared-bot-pending-open'

const mocks = vi.hoisted(() => ({
  error: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { error: mocks.error } }))

import { openBotChatsPanelFromSidebar } from './BotRow'
import { openBotChatsTab } from './bot-settings-open'
import { openBotWorkspace } from '@/lib/bot-catalog'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'

const HOME_ID = 'bot-home-1'
const HOME_KEY = `folder:${HOME_ID}`
const OTHER_HOME_KEY = 'folder:bot-home-2'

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

const POPPED_OUT_SNAPSHOT = {
  claims: [
    {
      windowKey: 'bot-win-1',
      windowNumber: 2,
      claims: [
        {
          kind: 'bot' as const,
          hostId: 'local' as const,
          homeWorkspaceKey: HOME_KEY,
          botId: BOT.id
        }
      ]
    }
  ],
  ownerByWorkspace: {
    [workspaceIdentityOf('local', HOME_KEY)]: 'bot-win-1'
  }
}

beforeEach(() => {
  mocks.error.mockReset()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  clearRuntimeCompatibilityCache()
  useAppStore.setState(useAppStore.getInitialState(), true)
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
})

afterEach(() => {
  document.dispatchEvent(new Event('pointerdown'))
  endSharedBotPendingOpen()
  clearRuntimeCompatibilityCache()
})

describe('All chats cross-window delivery and open guards', () => {
  it.each(['refuse', 'reject'] as const)(
    'reports failed cross-window All chats delivery without workspace-only fallback (%s)',
    async (failure) => {
      const select = vi.fn().mockResolvedValue(true)
      const openBot =
        failure === 'reject'
          ? vi.fn().mockRejectedValue(new Error('closed'))
          : vi.fn().mockResolvedValue({ ok: false })
      const previousApi = window.api
      Object.defineProperty(window, 'api', {
        configurable: true,
        value: { ...previousApi, ownership: { select, openBot } }
      })
      try {
        useAppStore.setState({
          activeWorktreeId: OTHER_HOME_KEY,
          rightSidebarOpen: false,
          rightSidebarTab: 'explorer'
        })
        setWindowOwnershipSnapshot(POPPED_OUT_SNAPSHOT, { hydrated: true })

        const onOpened = vi.fn()
        openBotChatsPanelFromSidebar(BOT, onOpened)
        await vi.waitFor(() =>
          expect(mocks.error).toHaveBeenCalledWith("Couldn't open this bot's chats.")
        )
        expect(select).not.toHaveBeenCalled()
        expect(onOpened).not.toHaveBeenCalled()

        mocks.error.mockReset()
        await openBotChatsTab(BOT)
        await vi.waitFor(() =>
          expect(mocks.error).toHaveBeenCalledWith("Couldn't open this bot's chats.")
        )
        expect(select).not.toHaveBeenCalled()
      } finally {
        Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
      }
    }
  )

  it('falls back to opening Chats locally when cross-window delivery fails after ownership returns to this window', async () => {
    const select = vi.fn().mockResolvedValue(true)
    const delivery = Promise.withResolvers<{ ok: boolean }>()
    const openBot = vi.fn(() => delivery.promise)
    const previousApi = window.api
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ...previousApi, ownership: { select, openBot } }
    })
    try {
      useAppStore.setState({
        activeWorktreeId: OTHER_HOME_KEY,
        activeView: 'terminal',
        rightSidebarOpen: false,
        rightSidebarTab: 'explorer'
      })
      useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
        entityId: 'home-chat',
        label: 'Home',
        activate: true
      })
      setWindowOwnershipSnapshot(POPPED_OUT_SNAPSHOT, { hydrated: true })

      const onOpened = vi.fn()
      openBotChatsPanelFromSidebar(BOT, onOpened)

      setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
      delivery.resolve({ ok: false })

      await vi.waitFor(() => expect(onOpened).toHaveBeenCalledOnce())
      expect(useAppStore.getState().activeWorktreeId).toBe(HOME_KEY)
      expect(useAppStore.getState().rightSidebarOpen).toBe(true)
      expect(useAppStore.getState().rightSidebarTab).toBe('bot-chats')
      expect(mocks.error).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
    }
  })

  it('skips local Chats fallback when the user switched views while routed delivery was pending', async () => {
    const select = vi.fn().mockResolvedValue(true)
    const delivery = Promise.withResolvers<{ ok: boolean }>()
    const openBot = vi.fn(() => delivery.promise)
    const previousApi = window.api
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ...previousApi, ownership: { select, openBot } }
    })
    try {
      useAppStore.setState({
        activeWorktreeId: OTHER_HOME_KEY,
        activeView: 'terminal',
        rightSidebarOpen: false,
        rightSidebarTab: 'explorer'
      })
      setWindowOwnershipSnapshot(POPPED_OUT_SNAPSHOT, { hydrated: true })

      const onOpened = vi.fn()
      openBotChatsPanelFromSidebar(BOT, onOpened)

      // User switches only activeView (e.g. opens Settings) before ownership returns and delivery fails.
      useAppStore.setState({ activeView: 'settings' })
      setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
      delivery.resolve({ ok: false })
      await Promise.resolve()
      await Promise.resolve()

      expect(onOpened).not.toHaveBeenCalled()
      expect(useAppStore.getState().activeView).toBe('settings')
      expect(useAppStore.getState().rightSidebarOpen).toBe(false)
      expect(mocks.error).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
    }
  })

  it('does not cancel an active pending chat open when openBotWorkspace is already superseded', async () => {
    const activeIntent = watchChatOpenIntent('local\0folder:bot-home-2\0live-thread')
    await expect(openBotWorkspace(BOT, { current: () => false })).resolves.toBe(false)
    expect(activeIntent.moved()).toBe(false)
    activeIntent.stop()
  })
})
