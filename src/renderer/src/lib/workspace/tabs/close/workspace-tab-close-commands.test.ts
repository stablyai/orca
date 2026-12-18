import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { useRunningTerminalCloseConfirmStore } from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import {
  getStructuredAgentSessionStatusFeed,
  resetStructuredAgentSessionStatusFeedsForTests
} from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { makeTestBot } from '../../../../../../shared/bots/bot.test-fixture'
import type { AgentSessionStatusEvent } from '../../../../../../shared/agent-session/agent-session-wire'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { createWorkspaceTabCloseCommands } from './workspace-tab-close-commands'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const HOME = 'folder:home'
const bot = makeTestBot({ id: 'home-bot', folderWorkspaceId: 'home', chatSessionId: 'home-chat' })
// Restored from a session saved before tabs carried a host.
const home: Tab = {
  id: 'home',
  entityId: 'home-chat',
  groupId: 'group',
  worktreeId: HOME,
  contentType: 'agent-session',
  label: 'Home',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 0
}

const openTabIds = (): string[] =>
  (useAppStore.getState().unifiedTabsByWorktree[HOME] ?? []).map((tab) => tab.id)

describe('closing a hostless Home', () => {
  const initial = useAppStore.getState()
  let main: TabsDrawnFromMain | undefined

  beforeEach(async () => {
    setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
    publishBots([bot], { threadReplies: false, webhooks: false }, 'local')
    useAppStore.setState({
      unifiedTabsByWorktree: { [HOME]: [home] },
      groupsByWorktree: {
        [HOME]: [{ id: 'group', worktreeId: HOME, activeTabId: 'home', tabOrder: ['home'] }]
      },
      // Not yet this app's: its records have not arrived.
      folderWorkspaces: []
    })
    main = await drawTabsFromMain(useAppStore)
    // Keep the tab hostless in the window store, as a save from before tabs carried a host restores it.
    useAppStore.setState({ unifiedTabsByWorktree: { [HOME]: [home] } })
  })

  afterEach(() => {
    main?.close()
    setBotHostListing({ hosts: [], updateNeeded: [] })
    useAppStore.setState(initial, true)
  })

  it('keeps a Home that locked while its close was pending', async () => {
    // Asked for while unlocked, as a pending admission or confirmation leaves it.
    const commands = createWorkspaceTabCloseCommands({ worktreeId: HOME, groupTabs: [home] })
    useAppStore.setState({ folderWorkspaces: [makeFolderWorkspace({ id: 'home' })] })
    commands.closeItem('home', { skipRunningProcessConfirm: true })
    await main!.settle()
    expect(openTabIds()).toEqual(['home'])
  })

  it('closes it while nothing proves this app owns the workspace', async () => {
    createWorkspaceTabCloseCommands({ worktreeId: HOME, groupTabs: [home] }).closeItem('home', {
      skipRunningProcessConfirm: true
    })
    await main!.settle()
    expect(openTabIds()).toEqual([])
  })
})

describe('closing a busy agent chat tab', () => {
  const initial = useAppStore.getState()
  const NORMAL_WORKTREE = 'repo::/wt-1'
  let main: TabsDrawnFromMain | undefined
  let stopFeed: (() => void) | undefined

  const botSideTab: Tab = {
    id: 'bot-side-tab',
    entityId: 'bot-side-session',
    groupId: 'group',
    worktreeId: HOME,
    executionHostId: 'local',
    contentType: 'agent-session',
    label: 'Release notes',
    customLabel: null,
    color: null,
    sortOrder: 1,
    createdAt: 1
  }

  const normalChatTab: Tab = {
    id: 'normal-chat-tab',
    entityId: 'normal-session',
    groupId: 'normal-group',
    worktreeId: NORMAL_WORKTREE,
    executionHostId: 'local',
    contentType: 'agent-session',
    label: 'Feature work',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }

  beforeEach(async () => {
    setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
    publishBots([bot], { threadReplies: false, webhooks: false }, 'local')
    useAppStore.setState({
      folderWorkspaces: [makeFolderWorkspace({ id: 'home' })],
      unifiedTabsByWorktree: {
        [HOME]: [home, botSideTab],
        [NORMAL_WORKTREE]: [normalChatTab]
      },
      groupsByWorktree: {
        [HOME]: [
          {
            id: 'group',
            worktreeId: HOME,
            activeTabId: botSideTab.id,
            tabOrder: [home.id, botSideTab.id]
          }
        ],
        [NORMAL_WORKTREE]: [
          {
            id: 'normal-group',
            worktreeId: NORMAL_WORKTREE,
            activeTabId: normalChatTab.id,
            tabOrder: [normalChatTab.id]
          }
        ]
      }
    })
    main = await drawTabsFromMain(useAppStore)
    useRunningTerminalCloseConfirmStore.getState().dismissRunningTerminalClose()

    // Feed real status-snapshot frames (carrying main's keepRunningOnClose verdict) into the local status feed.
    let emitResponse:
      | ((response: {
          id: string
          ok: true
          result: AgentSessionStatusEvent
          _meta: { runtimeId: string }
        }) => void)
      | undefined
    vi.stubGlobal('window', {
      api: {
        runtime: {
          subscribe: (
            _args: { method: string; params: unknown },
            onResponse: (response: {
              id: string
              ok: true
              result: AgentSessionStatusEvent
              _meta: { runtimeId: string }
            }) => void
          ) => {
            emitResponse = onResponse
            return { unsubscribe: () => {} }
          }
        }
      }
    })
    stopFeed = getStructuredAgentSessionStatusFeed({ kind: 'local' }).activate()
    await Promise.resolve()
    emitResponse?.({
      id: '1',
      ok: true,
      _meta: { runtimeId: 'local-rt' },
      result: {
        type: 'snapshot',
        sessions: [
          {
            sessionId: botSideTab.entityId,
            workspaceId: HOME,
            agent: 'claude',
            status: 'working',
            hostExecutionOwned: true,
            hostExecutionPhase: 'ready',
            keepRunningOnClose: true,
            latestPrompt: 'Draft release notes',
            updatedAt: 1_000
          },
          {
            sessionId: normalChatTab.entityId,
            workspaceId: NORMAL_WORKTREE,
            agent: 'claude',
            status: 'working',
            hostExecutionOwned: true,
            hostExecutionPhase: 'ready',
            latestPrompt: 'Fix bug',
            updatedAt: 1_000
          }
        ]
      }
    })
  })

  afterEach(() => {
    stopFeed?.()
    resetStructuredAgentSessionStatusFeedsForTests()
    useRunningTerminalCloseConfirmStore.getState().dismissRunningTerminalClose()
    main?.close()
    vi.unstubAllGlobals()
    setBotHostListing({ hosts: [], updateNeeded: [] })
    useAppStore.setState(initial, true)
  })

  it('closes a busy bot side chat immediately with no stop-agent confirm', async () => {
    createWorkspaceTabCloseCommands({
      worktreeId: HOME,
      groupTabs: [home, botSideTab]
    }).closeItem(botSideTab.id)
    await main!.settle()
    expect(useRunningTerminalCloseConfirmStore.getState().runningTerminalCloseConfirm).toBeNull()
    expect(openTabIds()).toEqual([home.id])
  })

  it('still shows the stop-agent confirm for a busy non-bot agent chat', async () => {
    createWorkspaceTabCloseCommands({
      worktreeId: NORMAL_WORKTREE,
      groupTabs: [normalChatTab]
    }).closeItem(normalChatTab.id)
    await main!.settle()
    const confirm = useRunningTerminalCloseConfirmStore.getState().runningTerminalCloseConfirm
    expect(confirm?.copyKind).toBe('chat-agent')
    expect(
      (useAppStore.getState().unifiedTabsByWorktree[NORMAL_WORKTREE] ?? []).map((t) => t.id)
    ).toEqual([normalChatTab.id])
  })
})
