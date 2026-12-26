import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../shared/bots/sidebar/bot-sidebar-view'
// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogContext } from '../../lib/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  getVisibleWorktreeShortcutTargets,
  setVisibleWorktreeShortcutTargets
} from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { refreshBotHost } from '@/lib/bot-catalog'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { useAppStore } from '@/store'
import { mascotAvatar } from '../../../../shared/bot-avatar'
import type { Bot } from '../../../../shared/bot-types'
import {
  botChatFoldKey,
  type BotChatTreeRead
} from '../../../../shared/bots/chat-tree/bot-chat-tree'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  getLineageGroupKey,
  getWorktreeLineageGroupKey
} from '../../../../shared/sidebar-list/sections/group-keys'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { SidebarBotsSection } from './sidebar/SidebarBotsSection'

const mockedBots: Bot[] = []
let mockedChatTree: BotChatTreeRead = { chats: [], workspaceChats: {} }

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (_target: unknown, method: string) => {
    if (method === 'bots.list') {
      return Promise.resolve({ bots: mockedBots })
    }
    if (method === 'bots.chatTree') {
      return Promise.resolve(mockedChatTree)
    }
    return Promise.resolve({ groups: [] })
  }
}))

const REPO: Repo = {
  id: 'repo-a',
  path: '/repo-a',
  displayName: 'repo-a',
  badgeColor: '#666',
  addedAt: 1
}

function makeBot(id: string, name: string, folderWorkspaceId: string): Bot {
  return {
    id,
    name,
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: id,
    folderWorkspaceId,
    agent: 'claude',
    avatar: mascotAvatar('A1'),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${id}`,
    sidebarOrder: 0,
    createdAt: 1,
    updatedAt: 1
  }
}

function makeWorker(id: string, botId: string, overrides: Partial<Worktree> = {}): Worktree {
  return {
    id,
    repoId: REPO.id,
    hostId: LOCAL_EXECUTION_HOST_ID,
    path: id.split('::')[1] ?? '/work',
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    botOwner: { installationId: 'inst-1', botId, how: 'created' },
    ...overrides
  }
}

function makeTerminalTab(id: string, worktreeId: string, ptyId: string): TerminalTab {
  return {
    id,
    ptyId,
    worktreeId,
    title: 'T',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

const decline = async (): Promise<boolean> => false
const FIXED_NOW = 1_700_000_000_000

describe('bot window shortcut targets match rendered rows (renderer#4)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mockedBots.length = 0
    mockedChatTree = { chats: [], workspaceChats: {} }
    setVisibleWorktreeShortcutTargets(null)
  })

  afterEach(() => {
    cleanup()
    setVisibleWorktreeShortcutTargets(null)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('uses smart-sort order, hides sleeping workers, and omits folded bot workers', async () => {
    const bot1 = makeBot('ada', 'Ada', 'fw-ada')
    const bot2 = makeBot('bea', 'Bea', 'fw-bea')
    const home1 = makeFolderWorkspace({ id: 'fw-ada', folderPath: '/bots/ada' })
    const home2 = makeFolderWorkspace({ id: 'fw-bea', folderPath: '/bots/bea' })
    const wSleep = makeWorker('repo-a::/w-sleep', bot1.id, {
      displayName: 'Sleep',
      lastActivityAt: 600
    })
    const wIdle = makeWorker('repo-a::/w-idle', bot1.id, {
      displayName: 'Idle',
      lastActivityAt: 500
    })
    const wWorking = makeWorker('repo-a::/w-working', bot1.id, {
      displayName: 'Working',
      lastActivityAt: 100
    })
    const wBea = makeWorker('repo-a::/w-bea', bot2.id, {
      displayName: 'Bea Worker',
      lastActivityAt: 150
    })
    mockedBots.push(bot1, bot2)

    useAppStore.setState({
      settings: getDefaultSettings('/fixture'),
      ownLineageInstallationId: 'inst-1',
      repos: [REPO],
      folderWorkspaces: [home1, home2],
      worktreesByRepo: { [REPO.id]: [wSleep, wIdle, wWorking, wBea] },
      activeView: 'terminal',
      activeWorkspaceKey: folderWorkspaceKey(home1.id),
      activeWorktreeId: null,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      collapsedGroups: new Set<string>(),
      botSidebarView: {
        sortBy: 'manual',
        hidePausedBots: false,
        hideSleepingBots: false,
        workerDisplay: DEFAULT_BOT_SIDEBAR_VIEW.workerDisplay,
        hideSleepingWorkers: true,
        hideSharedBots: false,
        hidePoppedOutBots: false
      },
      // Mark wWorking as working (smart-sorts above wIdle), wIdle & wBea as awake, and wSleep as sleeping (no live PTY).
      tabsByWorktree: {
        [wWorking.id]: [makeTerminalTab('tab-working', wWorking.id, 'pty-working')],
        [wIdle.id]: [makeTerminalTab('tab-idle', wIdle.id, 'pty-idle')],
        [wBea.id]: [makeTerminalTab('tab-bea', wBea.id, 'pty-bea')]
      },
      ptyIdsByTabId: {
        'tab-working': ['pty-working'],
        'tab-idle': ['pty-idle'],
        'tab-bea': ['pty-bea']
      },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [
          makePaneKey('tab-working', '11111111-1111-4111-8111-111111111111'),
          {
            paneKey: makePaneKey('tab-working', '11111111-1111-4111-8111-111111111111'),
            worktreeId: wWorking.id,
            state: 'working',
            prompt: '',
            agentType: 'claude',
            stateStartedAt: FIXED_NOW,
            stateHistory: [],
            updatedAt: FIXED_NOW
          } satisfies AgentStatusEntry
        ]
      ])
    })

    // Sanity check home identity exists before refresh.
    expect(getFolderWorkspaceHostIdentity(home1)).toContain('fw-ada')
    await refreshBotHost(LOCAL_EXECUTION_HOST_ID)

    // 1. Single-bot window: smart-sort puts wWorking before wIdle, and sleeping wSleep is hidden.
    const { rerender } = render(
      <ConfirmationDialogContext.Provider value={decline}>
        <TooltipProvider>
          <SidebarBotsSection
            onOpenBot={() => {}}
            windowScoped
            scopedClaims={[
              {
                kind: 'bot',
                hostId: LOCAL_EXECUTION_HOST_ID,
                botId: bot1.id,
                homeWorkspaceKey: folderWorkspaceKey(home1.id)
              }
            ]}
          />
        </TooltipProvider>
      </ConfirmationDialogContext.Provider>
    )
    await act(async () => {})
    await act(async () => {})

    expect(getVisibleWorktreeShortcutTargets().map((t) => t.id)).toEqual([
      folderWorkspaceKey(home1.id),
      wWorking.id,
      wIdle.id
    ])

    // 2. Multi-bot window with Bot 1 folded: Bot 1's workers leave the target list while Bot 2's stay.
    await act(async () => {
      useAppStore.setState({
        collapsedGroups: new Set([getLineageGroupKey(folderWorkspaceKey(home1.id))])
      })
    })
    rerender(
      <ConfirmationDialogContext.Provider value={decline}>
        <TooltipProvider>
          <SidebarBotsSection
            onOpenBot={() => {}}
            windowScoped
            scopedClaims={[
              {
                kind: 'bot',
                hostId: LOCAL_EXECUTION_HOST_ID,
                botId: bot1.id,
                homeWorkspaceKey: folderWorkspaceKey(home1.id)
              },
              {
                kind: 'bot',
                hostId: LOCAL_EXECUTION_HOST_ID,
                botId: bot2.id,
                homeWorkspaceKey: folderWorkspaceKey(home2.id)
              }
            ]}
          />
        </TooltipProvider>
      </ConfirmationDialogContext.Provider>
    )
    await act(async () => {})
    await act(async () => {})

    expect(getVisibleWorktreeShortcutTargets().map((t) => t.id)).toEqual([
      folderWorkspaceKey(home1.id),
      folderWorkspaceKey(home2.id),
      wBea.id
    ])
  })

  it('includes expanded child rows in visible order and drops them when their lineage group collapses', async () => {
    const bot1 = makeBot('ada-tree', 'Ada Tree', 'fw-ada-tree')
    const home1 = makeFolderWorkspace({ id: 'fw-ada-tree', folderPath: '/bots/ada-tree' })
    const wWorking = makeWorker('repo-a::/w-parent', bot1.id, {
      instanceId: 'repo-a::/w-parent#1',
      displayName: 'Working',
      lastActivityAt: 100
    })
    const wChild = makeWorker('repo-a::/w-child', bot1.id, {
      instanceId: 'repo-a::/w-child#1',
      displayName: 'Child',
      lastActivityAt: 90
    })
    const wIdle = makeWorker('repo-a::/w-sibling-idle', bot1.id, {
      displayName: 'Idle',
      lastActivityAt: 500
    })
    mockedBots.push(bot1)

    useAppStore.setState({
      settings: getDefaultSettings('/fixture'),
      ownLineageInstallationId: 'inst-1',
      repos: [REPO],
      folderWorkspaces: [home1],
      worktreesByRepo: { [REPO.id]: [wWorking, wChild, wIdle] },
      worktreeLineageById: {
        [wChild.id]: {
          worktreeId: wChild.id,
          worktreeInstanceId: `${wChild.id}#1`,
          parentWorktreeId: wWorking.id,
          parentWorktreeInstanceId: `${wWorking.id}#1`,
          origin: 'orchestration',
          capture: { source: 'orchestration-context', confidence: 'explicit' },
          createdAt: 1
        }
      },
      activeView: 'terminal',
      activeWorkspaceKey: folderWorkspaceKey(home1.id),
      activeWorktreeId: null,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      collapsedGroups: new Set<string>(),
      botSidebarView: {
        sortBy: 'manual',
        hidePausedBots: false,
        hideSleepingBots: false,
        workerDisplay: DEFAULT_BOT_SIDEBAR_VIEW.workerDisplay,
        hideSleepingWorkers: true,
        hideSharedBots: false,
        hidePoppedOutBots: false
      },
      tabsByWorktree: {
        [wWorking.id]: [makeTerminalTab('tab-parent', wWorking.id, 'pty-parent')],
        [wChild.id]: [makeTerminalTab('tab-child', wChild.id, 'pty-child')],
        [wIdle.id]: [makeTerminalTab('tab-sibling', wIdle.id, 'pty-sibling')]
      },
      ptyIdsByTabId: {
        'tab-parent': ['pty-parent'],
        'tab-child': ['pty-child'],
        'tab-sibling': ['pty-sibling']
      },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [
          makePaneKey('tab-parent', '22222222-2222-4222-8222-222222222222'),
          {
            paneKey: makePaneKey('tab-parent', '22222222-2222-4222-8222-222222222222'),
            worktreeId: wWorking.id,
            state: 'working',
            prompt: '',
            agentType: 'claude',
            stateStartedAt: FIXED_NOW,
            stateHistory: [],
            updatedAt: FIXED_NOW
          } satisfies AgentStatusEntry
        ]
      ])
    })

    await refreshBotHost(LOCAL_EXECUTION_HOST_ID)

    render(
      <ConfirmationDialogContext.Provider value={decline}>
        <TooltipProvider>
          <SidebarBotsSection
            onOpenBot={() => {}}
            windowScoped
            scopedClaims={[
              {
                kind: 'bot',
                hostId: LOCAL_EXECUTION_HOST_ID,
                botId: bot1.id,
                homeWorkspaceKey: folderWorkspaceKey(home1.id)
              }
            ]}
          />
        </TooltipProvider>
      </ConfirmationDialogContext.Provider>
    )
    await act(async () => {})
    await act(async () => {})

    // Expanded: Home / Working / Child / Idle.
    expect(getVisibleWorktreeShortcutTargets().map((t) => t.id)).toEqual([
      folderWorkspaceKey(home1.id),
      wWorking.id,
      wChild.id,
      wIdle.id
    ])

    act(() => {
      const { botSidebarView } = useAppStore.getState()
      useAppStore.setState({
        botSidebarView: { ...botSidebarView, compactRows: true, hideBotChats: true }
      })
    })
    expect(getVisibleWorktreeShortcutTargets().map((t) => t.id)).toEqual([
      folderWorkspaceKey(home1.id)
    ])

    await act(async () => {
      const { botSidebarView } = useAppStore.getState()
      useAppStore.setState({ botSidebarView: { ...botSidebarView, hideBotChats: false } })
    })
    expect(getVisibleWorktreeShortcutTargets().map((t) => t.id)).toEqual([
      folderWorkspaceKey(home1.id),
      wWorking.id,
      wChild.id,
      wIdle.id
    ])

    // Collapsing Working's lineage group hides Child from shortcut targets.
    await act(async () => {
      useAppStore.setState({
        collapsedGroups: new Set([getWorktreeLineageGroupKey(wWorking)])
      })
    })
    await act(async () => {})

    expect(getVisibleWorktreeShortcutTargets().map((t) => t.id)).toEqual([
      folderWorkspaceKey(home1.id),
      wWorking.id,
      wIdle.id
    ])
  })

  it('includes expanded child rows in visible order when rendered under BotSidebarChats', async () => {
    const bot1 = makeBot('ada-chats', 'Ada Chats', 'fw-ada-chats')
    const home1 = makeFolderWorkspace({ id: 'fw-ada-chats', folderPath: '/bots/ada-chats' })
    const wWorking = makeWorker('repo-a::/w-chat-parent', bot1.id, {
      instanceId: 'repo-a::/w-chat-parent#1',
      displayName: 'Working',
      lastActivityAt: 100
    })
    const wChild = makeWorker('repo-a::/w-chat-child', bot1.id, {
      instanceId: 'repo-a::/w-chat-child#1',
      displayName: 'Child',
      lastActivityAt: 90
    })
    const wIdle = makeWorker('repo-a::/w-chat-idle', bot1.id, {
      instanceId: 'repo-a::/w-chat-idle#1',
      displayName: 'Idle',
      lastActivityAt: 500
    })
    const chatId = 'chat-ada-chats'
    mockedBots.push(bot1)
    mockedChatTree = {
      chats: [
        {
          chatId,
          title: 'Home Chat',
          origin: 'home',
          tab: true,
          live: 'replying',
          lastActiveAt: FIXED_NOW,
          unread: false,
          closed: false,
          running: [
            {
              key: 'worker-parent',
              title: 'Working',
              state: 'running',
              startedAt: FIXED_NOW,
              worktreeId: wWorking.id
            }
          ],
          runningTotal: 1,
          finished: [],
          finishedTotal: 0,
          failedTotal: 0
        }
      ],
      workspaceChats: {
        [wWorking.id]: chatId,
        [wIdle.id]: chatId
      }
    }

    useAppStore.setState({
      settings: getDefaultSettings('/fixture'),
      ownLineageInstallationId: 'inst-1',
      repos: [REPO],
      folderWorkspaces: [home1],
      worktreesByRepo: { [REPO.id]: [wWorking, wChild, wIdle] },
      worktreeLineageById: {
        [wChild.id]: {
          worktreeId: wChild.id,
          worktreeInstanceId: `${wChild.id}#1`,
          parentWorktreeId: wWorking.id,
          parentWorktreeInstanceId: `${wWorking.id}#1`,
          origin: 'orchestration',
          capture: { source: 'orchestration-context', confidence: 'explicit' },
          createdAt: 1
        }
      },
      activeView: 'terminal',
      activeWorkspaceKey: folderWorkspaceKey(home1.id),
      activeWorktreeId: null,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      collapsedGroups: new Set<string>(),
      botChatFolds: {
        [botChatFoldKey(bot1.hostId, bot1.id, chatId)]: 'open'
      },
      botSidebarView: {
        sortBy: 'manual',
        hidePausedBots: false,
        hideSleepingBots: false,
        workerDisplay: DEFAULT_BOT_SIDEBAR_VIEW.workerDisplay,
        hideSleepingWorkers: true,
        hideSharedBots: false,
        hidePoppedOutBots: false
      },
      tabsByWorktree: {
        [wWorking.id]: [makeTerminalTab('tab-chat-parent', wWorking.id, 'pty-chat-parent')],
        [wChild.id]: [makeTerminalTab('tab-chat-child', wChild.id, 'pty-chat-child')],
        [wIdle.id]: [makeTerminalTab('tab-chat-idle', wIdle.id, 'pty-chat-idle')]
      },
      ptyIdsByTabId: {
        'tab-chat-parent': ['pty-chat-parent'],
        'tab-chat-child': ['pty-chat-child'],
        'tab-chat-idle': ['pty-chat-idle']
      },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [
          makePaneKey('tab-chat-parent', '33333333-3333-4333-8333-333333333333'),
          {
            paneKey: makePaneKey('tab-chat-parent', '33333333-3333-4333-8333-333333333333'),
            worktreeId: wWorking.id,
            state: 'working',
            prompt: '',
            agentType: 'claude',
            stateStartedAt: FIXED_NOW,
            stateHistory: [],
            updatedAt: FIXED_NOW
          } satisfies AgentStatusEntry
        ]
      ])
    })

    await refreshBotHost(LOCAL_EXECUTION_HOST_ID)

    render(
      <ConfirmationDialogContext.Provider value={decline}>
        <TooltipProvider>
          <SidebarBotsSection
            onOpenBot={() => {}}
            windowScoped
            scopedClaims={[
              {
                kind: 'bot',
                hostId: LOCAL_EXECUTION_HOST_ID,
                botId: bot1.id,
                homeWorkspaceKey: folderWorkspaceKey(home1.id)
              }
            ]}
          />
        </TooltipProvider>
      </ConfirmationDialogContext.Provider>
    )
    await act(async () => {})
    await act(async () => {})

    // Under BotSidebarChats: Home -> open chat's Working -> expanded Child -> stray Idle.
    expect(getVisibleWorktreeShortcutTargets().map((t) => t.id)).toEqual([
      folderWorkspaceKey(home1.id),
      wWorking.id,
      wChild.id,
      wIdle.id
    ])
  })
})
