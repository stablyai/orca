// @vitest-environment happy-dom
import { cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { STRUCTURED_AGENT_SESSION_REVEAL_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat, BotChatTreeRead } from '../../../../shared/bots/bot-chat-tree'
import type { Worktree } from '../../../../shared/worktree/types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotSidebarChats } from './BotSidebarChats'
import BotChatsPanel from './BotChatsPanel'
import { revealBotChats } from './bot-settings-open'
import type { BotChatTree } from './use-bot-chat-tree'
import { useRightSidebarActivityBot } from '../right-sidebar/activity-bar/use-right-sidebar-activity-items'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'

const REMOTE_ENV_ID = 'remote-host-1'
const REMOTE_HOST_ID = `runtime:${REMOTE_ENV_ID}` as const
const HOME_ID = 'remote-bot-home'
const HOME_KEY = folderWorkspaceKey(HOME_ID)
const HOME_SESSION = '00000000-0000-4000-8000-000000000001'
const FEISHU_DM_SESSION = '00000000-0000-4000-8000-000000000002'

const REMOTE_BOT: Bot = stampBotHost(REMOTE_HOST_ID, {
  id: 'bot-remote',
  name: 'Feishu Test Bot',
  hostId: 'local',
  folder: 'feishu-test',
  folderWorkspaceId: HOME_ID,
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: HOME_SESSION,
  createdAt: 1,
  updatedAt: 1
})

const REMOTE_CHATS: BotChatTreeChat[] = [
  {
    chatId: HOME_SESSION,
    title: 'Home Chat',
    origin: 'home',
    live: 'idle',
    lastActiveAt: 1_700_000_000_000,
    unread: false,
    closed: false,
    tab: true,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  },
  {
    chatId: FEISHU_DM_SESSION,
    title: '你好',
    origin: 'lark',
    live: 'idle',
    lastActiveAt: 1_700_000_050_000,
    unread: false,
    unseen: true,
    closed: false,
    tab: false,
    preview: '你好！有什么可以帮你？',
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }
]

const NO_WORKSPACES: Worktree[] = []
const NO_CHILDREN = new Map<string, Worktree[]>()
const NO_STEPS: Record<string, number> = {}

const rpcCalls: { host: unknown; method: string; params: unknown }[] = []

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (host: unknown, method: string, params?: unknown) => {
    rpcCalls.push({ host, method, params })
    if (method === 'bots.list') {
      return { bots: [REMOTE_BOT] }
    }
    if (method === 'bots.chatTree') {
      return { chats: REMOTE_CHATS, workspaceChats: {} } satisfies BotChatTreeRead
    }
    if (method === 'orchestration.partyLocation') {
      return {
        location: { kind: 'chat', sessionId: FEISHU_DM_SESSION, worktreeId: HOME_KEY }
      }
    }
    if (method === 'agentSession.reveal') {
      return {
        ok: true,
        sessionId: FEISHU_DM_SESSION,
        workspaceId: HOME_KEY,
        agent: 'claude',
        readable: true
      }
    }
    if (method === 'bots.chats.seen' || method === 'session.tabs.activate') {
      return { ok: true }
    }
    return {}
  },
  callRuntimeRpcResponse: async (host: unknown, method: string, params?: unknown) => {
    rpcCalls.push({ host, method, params })
    return { id: 'rpc-1', ok: true as const, result: {} }
  }
}))

vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: async (_envId: string, capability: string) =>
    capability === STRUCTURED_AGENT_SESSION_REVEAL_RUNTIME_CAPABILITY
}))

vi.mock('@/runtime/web-session-tabs-sync/inventory/paired-chat-tab-reply', () => ({
  readPairedChatTab: async ({
    worktreeId,
    sessionId
  }: {
    worktreeId: string
    sessionId: string
  }) => {
    const revealed = rpcCalls.some((call) => call.method === 'agentSession.reveal')
    if (!revealed) {
      return
    }
    const state = useAppStore.getState()
    const existing = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
      (tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId
    )
    if (!existing) {
      state.createUnifiedTab(worktreeId, 'agent-session', {
        entityId: sessionId,
        label: '你好',
        executionHostId: REMOTE_HOST_ID,
        activate: false
      })
    }
  }
}))

describe('background Feishu DM discovery from the bot sidebar on a remote host', () => {
  beforeEach(() => {
    rpcCalls.length = 0
    clearRuntimeCompatibilityCache()
    useAppStore.setState(useAppStore.getInitialState(), true)
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: HOME_KEY,
      activeWorkspaceKey: HOME_KEY,
      activeWorkspaceExecutionHostId: REMOTE_HOST_ID,
      rightSidebarOpen: false,
      rightSidebarTab: 'bot-activity',
      folderWorkspaces: [
        makeFolderWorkspace({
          id: HOME_ID,
          name: REMOTE_BOT.name,
          projectGroupId: 'bots',
          folderPath: '/srv/bots/feishu-test',
          executionHostId: REMOTE_HOST_ID
        })
      ]
    })
    useAppStore.getState().createUnifiedTab(HOME_KEY, 'agent-session', {
      entityId: HOME_SESSION,
      label: 'Home Chat',
      executionHostId: REMOTE_HOST_ID,
      activate: true
    })
    setBotHostListing(
      {
        hosts: [
          { hostId: 'local', state: 'live' },
          { hostId: REMOTE_HOST_ID, state: 'live' }
        ],
        updateNeeded: []
      },
      undefined,
      true
    )
    publishBots([REMOTE_BOT], undefined, REMOTE_HOST_ID)
  })

  afterEach(() => {
    cleanup()
    publishBots([], undefined, REMOTE_HOST_ID)
    setBotHostListing(
      { hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] },
      undefined,
      true
    )
    clearRuntimeCompatibilityCache()
    document.dispatchEvent(new Event('pointerdown'))
  })

  it('discovers a tabless remote Feishu DM via All chats, opens its history once, and focuses the existing tab on repeat open', async () => {
    const tree: BotChatTree = {
      chats: REMOTE_CHATS,
      workspaceChats: {},
      loadMore: () => {},
      state: 'ready',
      refreshFailed: false,
      landed: true,
      changeUnread: false,
      retry: () => {}
    }

    const sidebar = render(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <BotSidebarChats
            bot={REMOTE_BOT}
            isActive
            tree={tree}
            workspaces={NO_WORKSPACES}
            allWorkspaces={NO_WORKSPACES}
            lineageChildrenByParentIdentity={NO_CHILDREN}
            activeLine={undefined}
            steps={NO_STEPS}
            onStep={() => {}}
            showOlder={false}
            onToggleOlder={() => {}}
            onOpen={() => {}}
          />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )

    // Left sidebar keeps only Home Chat listed (no auto-popped background Feishu DM tab).
    const sidebarChats = [...sidebar.container.querySelectorAll('[data-bot-sidebar-chat]')].map(
      (el) => el.getAttribute('data-bot-sidebar-chat')
    )
    expect(sidebarChats).toEqual([HOME_SESSION])
    expect(useAppStore.getState().unifiedTabsByWorktree[HOME_KEY]).toHaveLength(1)

    // Selected bot exposes a clear entry to open the full Chats list with the unlisted count.
    const allChatsButton = sidebar.container.querySelector<HTMLButtonElement>(
      '[data-bot-sidebar-all-chats]'
    )
    expect(allChatsButton?.textContent).toBe('All chats · 1 more')
    fireEvent.click(allChatsButton!)

    await vi.waitFor(() => {
      const state = useAppStore.getState()
      expect(state.rightSidebarOpen).toBe(true)
      expect(state.rightSidebarTab).toBe('bot-chats')
    })

    // The existing Chats panel lists the tabless background Feishu DM chat.
    const chatsPanel = render(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <BotChatsPanel />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )
    const dmButton = await chatsPanel.findByRole('button', { name: /你好 · Feishu \/ Lark chat/ })

    // Opening the Feishu DM reveals and activates the existing session without starting a new chat.
    fireEvent.click(dmButton)
    await vi.waitFor(() => {
      const tabs = useAppStore.getState().unifiedTabsByWorktree[HOME_KEY] ?? []
      expect(tabs.map((tab) => tab.entityId)).toEqual([HOME_SESSION, FEISHU_DM_SESSION])
      expect(useAppStore.getState().getActiveTab(HOME_KEY)?.entityId).toBe(FEISHU_DM_SESSION)
    })
    expect(rpcCalls.filter((call) => call.method === 'agentSession.reveal')).toHaveLength(1)
    expect(rpcCalls.filter((call) => call.method === 'bots.session.start')).toHaveLength(0)

    // Switch back to Home Chat, then click the Feishu DM row again: focuses the existing tab only.
    const homeTab = (useAppStore.getState().unifiedTabsByWorktree[HOME_KEY] ?? []).find(
      (tab) => tab.entityId === HOME_SESSION
    )!
    useAppStore.getState().activateTab(homeTab.id, { worktreeId: HOME_KEY })
    expect(useAppStore.getState().getActiveTab(HOME_KEY)?.entityId).toBe(HOME_SESSION)

    fireEvent.click(dmButton)
    await vi.waitFor(() => {
      expect(useAppStore.getState().getActiveTab(HOME_KEY)?.entityId).toBe(FEISHU_DM_SESSION)
    })
    expect(useAppStore.getState().unifiedTabsByWorktree[HOME_KEY]).toHaveLength(2)
    expect(rpcCalls.filter((call) => call.method === 'agentSession.reveal')).toHaveLength(1)
  })

  it('focuses BotChatsPanel when it mounts after a delayed lazy load and cancels if the user leaves Chats first', () => {
    // Request Chats before the lazy panel has mounted (no rAF ticks needed).
    revealBotChats()
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    expect(useAppStore.getState().rightSidebarTab).toBe('bot-chats')

    const mounted = render(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <BotChatsPanel />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )
    const panel = mounted.container.querySelector<HTMLElement>('[data-bot-chats-panel]')
    expect(panel).not.toBeNull()
    expect(document.activeElement).toBe(panel)

    mounted.unmount()
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }

    // Leaving Chats before the panel mounts cancels the pending focus request.
    revealBotChats()
    useAppStore.getState().setRightSidebarTab('bot-activity')
    useAppStore.getState().setRightSidebarTab('bot-chats')

    const remounted = render(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <BotChatsPanel />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )
    const secondPanel = remounted.container.querySelector<HTMLElement>('[data-bot-chats-panel]')
    expect(secondPanel).not.toBeNull()
    expect(document.activeElement).not.toBe(secondPanel)
  })

  it('preserves person workspace keys for teammate host resolution while still scoping ordinary folders by host', () => {
    const mateAccountId = 'acct-mate'
    const mateHomeSession = '00000000-0000-4000-8000-000000000099'
    const localBot: Bot = {
      ...REMOTE_BOT,
      id: 'bot-local',
      name: 'Local Bot',
      hostId: 'local',
      shares: [
        {
          kind: 'account',
          shareId: 'share-1',
          accountId: mateAccountId,
          name: 'Maya',
          email: 'maya@example.com',
          addedAt: 1,
          homeSessionId: mateHomeSession
        }
      ]
    }
    publishBots([localBot], undefined, 'local')

    try {
      const view = personWorkspaceKey({
        folderWorkspaceId: HOME_ID,
        botId: localBot.id,
        accountId: mateAccountId
      })
      useAppStore.setState({
        activeWorktreeId: view,
        activeWorkspaceKey: view,
        activeWorkspaceExecutionHostId: toRuntimeExecutionHostId(teammateViewOwner(view))
      })
      const teammateHook = renderHook(() => useRightSidebarActivityBot(true))
      expect(teammateHook.result.current?.id).toBe(localBot.id)
      expect(teammateHook.result.current?.chatSessionId).toBe(mateHomeSession)

      // Ordinary folders sharing HOME_ID across local and remote hosts still resolve to the active host's bot.
      useAppStore.setState({
        activeWorktreeId: HOME_KEY,
        activeWorkspaceKey: HOME_KEY,
        activeWorkspaceExecutionHostId: REMOTE_HOST_ID
      })
      const remoteHook = renderHook(() => useRightSidebarActivityBot(true))
      expect(remoteHook.result.current?.id).toBe(REMOTE_BOT.id)
    } finally {
      publishBots([], undefined, 'local')
    }
  })
})
