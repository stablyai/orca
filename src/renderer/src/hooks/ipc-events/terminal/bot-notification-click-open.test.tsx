// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as BotCatalogModule from '@/lib/bot-catalog'
import type * as BotLinkOpenModule from '@/lib/bot-link-open'
import {
  hasPendingBotItemOpenRequest,
  useBotItemOpenRequest
} from '@/components/bots/items/bot-item-open'
import {
  cancelPendingChatOpen,
  watchChatOpenIntent
} from '@/lib/agent-session/open/chat-open-intent'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store/index'
import type { Bot } from '../../../../../shared/bot-types'
import { structuredAgentSessionHostTabId } from '../../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { botItemPaneKey } from '../../../../../shared/bots/bot-notification-pane-keys'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { LOCAL_STRUCTURED_SESSION_OWNER } from '@/runtime/native-chat/local-sessions/local-structured-session-owner'
import {
  peekWebSessionFocusIntent,
  resetWebSessionFocusIntentForTests
} from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import { registerTerminalUiRoutingIpcBridge } from './terminal-ui-routing-ipc-bridge'

const mocks = vi.hoisted(() => ({
  activateAiVaultStructuredSession: vi.fn(async () => true),
  fetchBotHomeFolders: vi.fn(async () => {}),
  refreshBotHost: vi.fn(async () => {})
}))

vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: mocks.activateAiVaultStructuredSession
}))

vi.mock('@/lib/bot-link-open', async (importOriginal) => ({
  ...(await importOriginal<typeof BotLinkOpenModule>()),
  fetchBotHomeFolders: mocks.fetchBotHomeFolders
}))

vi.mock('@/lib/bot-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof BotCatalogModule>()),
  refreshBotHost: mocks.refreshBotHost
}))

const REMOTE_HOST_ID = toRuntimeExecutionHostId('env-1')
const BOT_FOLDER_ID = 'bot-home'
const BOT_WORKTREE_ID = `folder:${BOT_FOLDER_ID}`
const ITEM_UID = '0b6e2f1a-4c3d-4e5f-8a9b-1c2d3e4f5a6b'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the catalog/routing fields read by bot home and item opening.
const LOCAL_BOT = {
  id: 'bot-local',
  hostId: LOCAL_EXECUTION_HOST_ID,
  name: 'Local Bot',
  folderWorkspaceId: BOT_FOLDER_ID,
  chatSessionId: 'chat-local'
} as unknown as Bot

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the catalog/routing fields read by bot home and chat opening.
const REMOTE_BOT = {
  id: 'bot-remote',
  hostId: REMOTE_HOST_ID,
  name: 'Remote Bot',
  folderWorkspaceId: BOT_FOLDER_ID,
  chatSessionId: 'chat-remote'
} as unknown as Bot

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: store fixture provides only the folder fields consulted during folder activation.
const LOCAL_FOLDER = {
  id: BOT_FOLDER_ID,
  name: 'Local Bot',
  folderPath: '/bots/local-bot',
  projectGroupId: null,
  connectionId: null,
  executionHostId: LOCAL_EXECUTION_HOST_ID
} as unknown as FolderWorkspace

const OTHER_FOLDER_ID = 'other-bot-home'
const OTHER_WORKTREE_ID = `folder:${OTHER_FOLDER_ID}`

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the catalog/routing fields read by bot home and item opening.
const OTHER_REMOTE_BOT = {
  id: 'bot-remote-other',
  hostId: REMOTE_HOST_ID,
  name: 'Other Remote Bot',
  folderWorkspaceId: OTHER_FOLDER_ID,
  chatSessionId: 'chat-remote-other'
} as unknown as Bot

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: store fixture provides only the folder fields consulted during folder activation.
const OTHER_REMOTE_FOLDER = {
  id: OTHER_FOLDER_ID,
  name: 'Other Remote Bot',
  folderPath: '/bots/other-remote-bot',
  projectGroupId: null,
  connectionId: null,
  executionHostId: REMOTE_HOST_ID
} as unknown as FolderWorkspace

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: store fixture provides only the folder fields consulted during folder activation.
const PLAIN_FOLDER = {
  id: 'plain-folder',
  name: 'Plain Folder',
  folderPath: '/projects/plain-folder',
  projectGroupId: null,
  connectionId: null,
  executionHostId: LOCAL_EXECUTION_HOST_ID
} as unknown as FolderWorkspace

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((next) => {
    resolve = next
  })
  return { promise, resolve }
}

function ClearAsk({ bot }: { bot: Bot }): null {
  useBotItemOpenRequest(bot, () => {})
  return null
}

type Listener = (payload: unknown) => void
const listeners = new Map<string, Listener>()
let unsubs: (() => void)[] = []

beforeEach(() => {
  mocks.activateAiVaultStructuredSession.mockClear()
  mocks.fetchBotHomeFolders.mockReset().mockImplementation(async () => {})
  mocks.refreshBotHost.mockReset().mockImplementation(async () => {})
  useAppStore.setState(useAppStore.getInitialState(), true)
  setBotHostListing({
    hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
    updateNeeded: []
  })
  publishBots([], undefined, LOCAL_EXECUTION_HOST_ID)
  const ui = new Proxy(
    {},
    {
      get: (_target, name: string) =>
        name.startsWith('on')
          ? (listener: Listener) => {
              listeners.set(name, listener)
              return () => listeners.delete(name)
            }
          : () => undefined
    }
  )
  vi.stubGlobal('api', { ...window.api, ui })
  registerTerminalUiRoutingIpcBridge(unsubs)
})

afterEach(() => {
  render(
    <>
      <ClearAsk bot={LOCAL_BOT} />
      <ClearAsk bot={OTHER_REMOTE_BOT} />
    </>
  )
  cleanup()
  for (const unsub of unsubs) {
    unsub()
  }
  unsubs = []
  listeners.clear()
  cancelPendingChatOpen()
  resetWebSessionFocusIntentForTests()
  setBotHostListing({
    hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
    updateNeeded: []
  })
  publishBots([], undefined, LOCAL_EXECUTION_HOST_ID)
  publishBots([], undefined, REMOTE_HOST_ID)
  vi.unstubAllGlobals()
})

describe('bot notification click handling in onFocusEditorTab', () => {
  it('opens the bot home and item panel when a bot-item notification is clicked', async () => {
    publishBots([LOCAL_BOT], undefined, LOCAL_EXECUTION_HOST_ID)
    useAppStore.setState({
      folderWorkspaces: [LOCAL_FOLDER],
      projectGroups: [],
      repos: [],
      activeView: 'settings',
      activeWorktreeId: null
    })

    listeners.get('onFocusEditorTab')!({
      tabId: '',
      worktreeId: BOT_WORKTREE_ID,
      paneKey: botItemPaneKey(ITEM_UID),
      userInitiated: true,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })

    await vi.waitFor(() => {
      const state = useAppStore.getState()
      expect(state.activeWorktreeId).toBe(BOT_WORKTREE_ID)
      expect(state.activeView).toBe('terminal')
      expect(state.rightSidebarTab).toBe('bot-activity')
      expect(state.rightSidebarOpen).toBe(true)
      expect(hasPendingBotItemOpenRequest(LOCAL_BOT)).toBe(true)
    })
  })

  it('refreshes the host bot catalog before opening a tabless bot chat on a cold catalog', async () => {
    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: REMOTE_HOST_ID, state: 'live' }
      ],
      updateNeeded: []
    })
    mocks.refreshBotHost.mockImplementationOnce(async () => {
      publishBots([REMOTE_BOT], undefined, REMOTE_HOST_ID)
    })

    listeners.get('onFocusEditorTab')!({
      tabId: structuredAgentSessionTabId('chat-remote'),
      worktreeId: BOT_WORKTREE_ID,
      userInitiated: true,
      executionHostId: REMOTE_HOST_ID
    })

    await vi.waitFor(() => {
      expect(mocks.refreshBotHost).toHaveBeenCalledExactlyOnceWith(REMOTE_HOST_ID)
      expect(mocks.fetchBotHomeFolders).toHaveBeenCalledTimes(1)
      expect(mocks.activateAiVaultStructuredSession).toHaveBeenCalledExactlyOnceWith({
        structuredSession: { sessionId: 'chat-remote', workspaceId: BOT_WORKTREE_ID },
        executionHostId: REMOTE_HOST_ID
      })
    })
  })

  it('keeps explicit executionHostId authoritative when another host shares the folder id', async () => {
    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: REMOTE_HOST_ID, state: 'live' }
      ],
      updateNeeded: []
    })
    publishBots([LOCAL_BOT], undefined, LOCAL_EXECUTION_HOST_ID)
    publishBots([], undefined, REMOTE_HOST_ID)
    useAppStore.setState({
      folderWorkspaces: [LOCAL_FOLDER],
      projectGroups: [],
      repos: [],
      activeView: 'settings',
      activeWorktreeId: null
    })

    listeners.get('onFocusEditorTab')!({
      tabId: '',
      worktreeId: BOT_WORKTREE_ID,
      paneKey: botItemPaneKey(ITEM_UID),
      userInitiated: true,
      executionHostId: REMOTE_HOST_ID
    })

    await vi.waitFor(() => {
      expect(mocks.refreshBotHost).toHaveBeenCalledExactlyOnceWith(REMOTE_HOST_ID)
    })
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
    expect(hasPendingBotItemOpenRequest(LOCAL_BOT)).toBe(false)
    expect(mocks.fetchBotHomeFolders).not.toHaveBeenCalled()
  })

  it('ignores stale async chat and item notification opens after a newer click', async () => {
    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: REMOTE_HOST_ID, state: 'live' }
      ],
      updateNeeded: []
    })
    publishBots([LOCAL_BOT], undefined, LOCAL_EXECUTION_HOST_ID)
    publishBots([OTHER_REMOTE_BOT], undefined, REMOTE_HOST_ID)
    useAppStore.setState({
      folderWorkspaces: [OTHER_REMOTE_FOLDER],
      projectGroups: [],
      repos: [],
      activeView: 'settings',
      activeWorktreeId: null
    })

    const chatFetch = createDeferred()
    mocks.fetchBotHomeFolders.mockImplementationOnce(() => chatFetch.promise)

    listeners.get('onFocusEditorTab')!({
      tabId: structuredAgentSessionTabId('chat-local'),
      worktreeId: BOT_WORKTREE_ID,
      userInitiated: true,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    await vi.waitFor(() => {
      expect(mocks.fetchBotHomeFolders).toHaveBeenCalledTimes(1)
    })
    listeners.get('onFocusEditorTab')!({
      tabId: structuredAgentSessionTabId('chat-remote-other'),
      worktreeId: OTHER_WORKTREE_ID,
      userInitiated: true,
      executionHostId: REMOTE_HOST_ID
    })
    await vi.waitFor(() => {
      expect(mocks.activateAiVaultStructuredSession).toHaveBeenCalledExactlyOnceWith({
        structuredSession: { sessionId: 'chat-remote-other', workspaceId: OTHER_WORKTREE_ID },
        executionHostId: REMOTE_HOST_ID
      })
    })
    chatFetch.resolve()
    for (let i = 0; i < 4; i++) {
      await Promise.resolve()
    }
    expect(mocks.activateAiVaultStructuredSession).toHaveBeenCalledTimes(1)

    const itemFetch = createDeferred()
    mocks.fetchBotHomeFolders.mockImplementationOnce(() => itemFetch.promise)

    listeners.get('onFocusEditorTab')!({
      tabId: '',
      worktreeId: BOT_WORKTREE_ID,
      paneKey: botItemPaneKey(ITEM_UID),
      userInitiated: true,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    await vi.waitFor(() => {
      expect(mocks.fetchBotHomeFolders).toHaveBeenCalledTimes(2)
    })
    listeners.get('onFocusEditorTab')!({
      tabId: '',
      worktreeId: OTHER_WORKTREE_ID,
      paneKey: botItemPaneKey(ITEM_UID),
      userInitiated: true,
      executionHostId: REMOTE_HOST_ID
    })
    await vi.waitFor(() => {
      expect(useAppStore.getState().activeWorktreeId).toBe(OTHER_WORKTREE_ID)
      expect(hasPendingBotItemOpenRequest(OTHER_REMOTE_BOT)).toBe(true)
    })
    itemFetch.resolve()
    for (let i = 0; i < 4; i++) {
      await Promise.resolve()
    }
    expect(useAppStore.getState().activeWorktreeId).toBe(OTHER_WORKTREE_ID)
    expect(hasPendingBotItemOpenRequest(LOCAL_BOT)).toBe(false)
  })

  it('falls back to focusChatWhenListed when a plain folder workspace has no bot', async () => {
    const plainWorktreeId = `folder:${PLAIN_FOLDER.id}`
    const plainTabId = structuredAgentSessionTabId('plain-chat')
    useAppStore.setState({
      folderWorkspaces: [PLAIN_FOLDER],
      projectGroups: [],
      repos: [],
      activeView: 'settings',
      activeWorktreeId: null
    })

    listeners.get('onFocusEditorTab')!({
      tabId: plainTabId,
      worktreeId: plainWorktreeId,
      userInitiated: true,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })

    await vi.waitFor(() => {
      expect(mocks.refreshBotHost).toHaveBeenCalledExactlyOnceWith(LOCAL_EXECUTION_HOST_ID)
      expect(useAppStore.getState().activeWorktreeId).toBe(plainWorktreeId)
      expect(
        peekWebSessionFocusIntent(
          { environmentId: LOCAL_STRUCTURED_SESSION_OWNER },
          plainWorktreeId
        )?.hostTabId
      ).toBe(structuredAgentSessionHostTabId('plain-chat'))
    })
    expect(mocks.activateAiVaultStructuredSession).not.toHaveBeenCalled()
  })

  it('aborts pending notification opens when user navigation cancels or switches workspace during fetch', async () => {
    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: REMOTE_HOST_ID, state: 'live' }
      ],
      updateNeeded: []
    })
    publishBots([LOCAL_BOT], undefined, LOCAL_EXECUTION_HOST_ID)
    useAppStore.setState({
      folderWorkspaces: [OTHER_REMOTE_FOLDER],
      projectGroups: [],
      repos: [],
      activeView: 'settings',
      activeWorktreeId: null
    })

    const itemFetch = createDeferred()
    mocks.fetchBotHomeFolders.mockImplementationOnce(() => itemFetch.promise)

    listeners.get('onFocusEditorTab')!({
      tabId: '',
      worktreeId: BOT_WORKTREE_ID,
      paneKey: botItemPaneKey(ITEM_UID),
      userInitiated: true,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    await vi.waitFor(() => {
      expect(mocks.fetchBotHomeFolders).toHaveBeenCalledTimes(1)
    })
    cancelPendingChatOpen()
    itemFetch.resolve()
    for (let i = 0; i < 4; i++) {
      await Promise.resolve()
    }
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
    expect(hasPendingBotItemOpenRequest(LOCAL_BOT)).toBe(false)

    const chatFetch = createDeferred()
    mocks.fetchBotHomeFolders.mockImplementationOnce(() => chatFetch.promise)

    listeners.get('onFocusEditorTab')!({
      tabId: structuredAgentSessionTabId('chat-local'),
      worktreeId: BOT_WORKTREE_ID,
      userInitiated: true,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    await vi.waitFor(() => {
      expect(mocks.fetchBotHomeFolders).toHaveBeenCalledTimes(2)
    })
    useAppStore.setState({ activeWorktreeId: OTHER_WORKTREE_ID, activeView: 'terminal' })
    chatFetch.resolve()
    for (let i = 0; i < 4; i++) {
      await Promise.resolve()
    }
    expect(useAppStore.getState().activeWorktreeId).toBe(OTHER_WORKTREE_ID)
    expect(mocks.activateAiVaultStructuredSession).not.toHaveBeenCalled()
  })

  it('retires an active chat-open intent when a bot-item notification is clicked on the active workspace', async () => {
    publishBots([LOCAL_BOT], undefined, LOCAL_EXECUTION_HOST_ID)
    useAppStore.setState({
      folderWorkspaces: [LOCAL_FOLDER],
      projectGroups: [],
      repos: [],
      activeView: 'terminal',
      activeWorktreeId: BOT_WORKTREE_ID
    })

    const activeChatIntent = watchChatOpenIntent()
    try {
      listeners.get('onFocusEditorTab')!({
        tabId: '',
        worktreeId: BOT_WORKTREE_ID,
        paneKey: botItemPaneKey(ITEM_UID),
        userInitiated: true,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      })

      expect(activeChatIntent.moved()).toBe(true)
      await vi.waitFor(() => {
        expect(hasPendingBotItemOpenRequest(LOCAL_BOT)).toBe(true)
      })
    } finally {
      activeChatIntent.stop()
    }
  })

  it('cancels a pending bot chat notification open when a terminal notification arrives on the active workspace', async () => {
    publishBots([LOCAL_BOT], undefined, LOCAL_EXECUTION_HOST_ID)
    useAppStore.setState({
      folderWorkspaces: [OTHER_REMOTE_FOLDER],
      projectGroups: [],
      repos: [],
      activeView: 'terminal',
      activeWorktreeId: OTHER_WORKTREE_ID
    })

    const chatFetch = createDeferred()
    mocks.fetchBotHomeFolders.mockImplementationOnce(() => chatFetch.promise)

    listeners.get('onFocusEditorTab')!({
      tabId: structuredAgentSessionTabId('chat-local'),
      worktreeId: BOT_WORKTREE_ID,
      userInitiated: true,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    await vi.waitFor(() => {
      expect(mocks.fetchBotHomeFolders).toHaveBeenCalledTimes(1)
    })

    listeners.get('onFocusTerminal')!({
      tabId: 'tab-1',
      worktreeId: OTHER_WORKTREE_ID,
      leafId: 'leaf-1',
      ackPaneKeyOnSuccess: 'tab-1::leaf-1',
      flashFocusedPane: true
    })

    chatFetch.resolve()
    for (let i = 0; i < 4; i++) {
      await Promise.resolve()
    }
    expect(mocks.activateAiVaultStructuredSession).not.toHaveBeenCalled()
  })
})
