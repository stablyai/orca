import { describe, expect, it } from 'vitest'
import type {
  ActivityEvent,
  AgentPaneThread
} from '@/components/activity/threads/activity-thread-types'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { chatPaneKey } from '../../../../shared/agent-session/view/chat-pane-address'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../shared/bot-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { MAX_MENU_BAR_ACTIVITY_ITEMS_PER_SECTION } from '../../../../shared/tray/menu-bar-activity-types'
import { buildMenuBarActivitySnapshot } from './menu-bar-activity-selector'

function makeRepo(id: string, displayName: string): Repo {
  return {
    id,
    displayName,
    path: `/repos/${id}`,
    badgeColor: '#000000',
    addedAt: 0
  }
}

function makeBot(
  id: string,
  name: string,
  folderId: string,
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the Bot fields read by findBotByWorkspace and buildThreadItem.
  return { id, name, hostId, folderWorkspaceId: folderId } as Bot
}

function makeTab(id: string, worktreeId: string): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId,
    title: id,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

function makeAgentEntry(
  paneKey: string,
  overrides: Partial<AgentStatusEntry> = {}
): AgentStatusEntry {
  return {
    state: 'done',
    prompt: '',
    updatedAt: 1000,
    stateStartedAt: 1000,
    paneKey,
    stateHistory: [],
    ...overrides
  }
}

function makeEvent(
  worktree: Worktree,
  tab: TerminalTab,
  paneKey: string,
  entryOverrides: Partial<AgentStatusEntry> = {},
  unread = false
): ActivityEvent {
  const entry = makeAgentEntry(paneKey, entryOverrides)
  return {
    id: `evt-${paneKey}`,
    state: entry.state,
    timestamp: entry.updatedAt,
    observedAt: entry.updatedAt,
    worktree,
    repo: null,
    entry,
    tab,
    agentType: 'claude',
    agentAlive: false,
    unread
  }
}

function makeThread(
  overrides: Partial<AgentPaneThread> & {
    paneKey: string
    worktreeId: string
    displayName?: string
  }
): AgentPaneThread {
  const { paneKey, worktreeId, displayName, ...rest } = overrides
  const worktree =
    rest.worktree ??
    makeWorktree({
      id: worktreeId,
      repoId: 'repo-1',
      displayName: displayName ?? worktreeId
    })
  return {
    paneKey,
    paneTitle: rest.paneTitle ?? displayName ?? worktreeId,
    worktree,
    repo: rest.repo === undefined ? makeRepo('repo-1', 'Orca') : rest.repo,
    tab: makeTab(paneKey.split(':')[0] ?? 'tab-1', worktree.id),
    agentType: 'claude',
    currentAgentState: null,
    currentAgentEntry: null,
    responsePreview: '',
    latestTimestamp: 1000,
    latestEvent: null,
    events: [],
    unread: false,
    ...rest
  }
}

describe('buildMenuBarActivitySnapshot', () => {
  it('matches the Activity list: keeps all working sessions (including paired/bot sessions on the same workspace) and counts unread completed bot/workspace sessions until read', () => {
    const remoteHostId = toRuntimeExecutionHostId('env-devbox')
    const cnDevboxBot = makeBot('bot-devbox', 'cn.devbox', 'devbox-home', remoteHostId)
    const hbBot = makeBot('bot-hb', 'hb', 'hb-home', remoteHostId)

    const working1 = makeThread({
      paneKey: chatPaneKey('sess-work-1'),
      worktreeId: 'folder:devbox-home',
      worktree: makeWorktree({
        id: 'folder:devbox-home',
        repoId: 'folder',
        displayName: 'cn.devbox',
        hostId: remoteHostId
      }),
      repo: null,
      paneTitle: '浏览器调用两次的 logid 排查',
      currentAgentState: 'working',
      // Live working turns often still carry an unacknowledged event in the thread; must stay under Working, not Unread.
      unread: true,
      latestTimestamp: 3000
    })
    const working2 = makeThread({
      paneKey: chatPaneKey('sess-work-2'),
      worktreeId: 'folder:devbox-home',
      worktree: makeWorktree({
        id: 'folder:devbox-home',
        repoId: 'folder',
        displayName: 'cn.devbox',
        hostId: remoteHostId
      }),
      repo: null,
      paneTitle: '闵峰对话需求分析',
      currentAgentState: 'working',
      unread: false,
      latestTimestamp: 2900
    })
    const readDoneWt = makeWorktree({
      id: 'folder:devbox-home',
      repoId: 'folder',
      displayName: 'cn.devbox',
      hostId: remoteHostId
    })
    const readDonePaneKey = chatPaneKey('sess-done-read')
    const readDone = makeThread({
      paneKey: readDonePaneKey,
      worktreeId: 'folder:devbox-home',
      worktree: readDoneWt,
      repo: null,
      paneTitle: 'Home',
      latestEvent: makeEvent(
        readDoneWt,
        makeTab('sess-done-read', readDoneWt.id),
        readDonePaneKey,
        { state: 'done' },
        false
      ),
      unread: false,
      latestTimestamp: 2500
    })
    const unreadBotDoneWt = makeWorktree({
      id: 'folder:hb-home',
      repoId: 'folder',
      displayName: 'hb',
      hostId: remoteHostId
    })
    const unreadBotDonePaneKey = chatPaneKey('sess-hb-home')
    const unreadBotDone = makeThread({
      paneKey: unreadBotDonePaneKey,
      worktreeId: 'folder:hb-home',
      worktree: unreadBotDoneWt,
      repo: null,
      paneTitle: 'Home',
      latestEvent: makeEvent(
        unreadBotDoneWt,
        makeTab('sess-hb-home', unreadBotDoneWt.id),
        unreadBotDonePaneKey,
        { state: 'done' },
        true
      ),
      unread: true,
      latestTimestamp: 2000
    })

    const snapshot = buildMenuBarActivitySnapshot({
      threads: [working1, working2, readDone, unreadBotDone],
      bots: [cnDevboxBot, hbBot],
      defaultHostId: LOCAL_EXECUTION_HOST_ID
    })

    expect(snapshot.workingTotal).toBe(2)
    expect(snapshot.working.map((item) => [item.title, item.context, item.status])).toEqual([
      ['浏览器调用两次的 logid 排查', 'cn.devbox', 'working'],
      ['闵峰对话需求分析', 'cn.devbox', 'working']
    ])
    expect(snapshot.working[0]?.target).toEqual({
      kind: 'bot',
      botId: 'bot-devbox',
      hostId: remoteHostId,
      homeWorkspaceKey: 'folder:devbox-home',
      sessionId: 'sess-work-1'
    })

    expect(snapshot.unreadTotal).toBe(1)
    expect(snapshot.unread.map((item) => [item.title, item.context, item.status])).toEqual([
      ['Home', 'hb', 'done']
    ])
    expect(snapshot.unread[0]?.target).toEqual({
      kind: 'bot',
      botId: 'bot-hb',
      hostId: remoteHostId,
      homeWorkspaceKey: 'folder:hb-home',
      sessionId: 'sess-hb-home'
    })

    // Once the completed session is read, the unread count drops to 0 while Working stays 2.
    const afterRead = buildMenuBarActivitySnapshot({
      threads: [working1, working2, readDone, { ...unreadBotDone, unread: false }],
      bots: [cnDevboxBot, hbBot],
      defaultHostId: LOCAL_EXECUTION_HOST_ID
    })
    expect(afterRead.unreadTotal).toBe(0)
    expect(afterRead.unread).toEqual([])
    expect(afterRead.workingTotal).toBe(2)
  })

  it('orders Unread by priority (needs-you > failed > done > unread), keeps live child workers visible, and hides finished child workers', () => {
    const parent = makeThread({
      paneKey: 'tab-parent:0',
      worktreeId: 'repo-1::/p',
      paneTitle: 'Coordinator',
      currentAgentState: 'working',
      latestTimestamp: 1000
    })
    const liveChild = makeThread({
      paneKey: 'tab-child-live:0',
      worktreeId: 'repo-1::/p',
      paneTitle: 'Live dispatched worker',
      currentAgentState: 'working',
      currentAgentEntry: makeAgentEntry('tab-child-live:0', {
        state: 'working',
        orchestration: { taskId: 'task-1', dispatchId: 'd-1', parentPaneKey: 'tab-parent:0' }
      }),
      latestTimestamp: 4000
    })
    const finishedChildWt = makeWorktree({ id: 'repo-1::/p', repoId: 'repo-1' })
    const finishedChild = makeThread({
      paneKey: 'tab-child-done:0',
      worktreeId: 'repo-1::/p',
      worktree: finishedChildWt,
      paneTitle: 'Finished worker',
      latestEvent: makeEvent(
        finishedChildWt,
        makeTab('tab-child-done', finishedChildWt.id),
        'tab-child-done:0',
        {
          state: 'done',
          orchestration: { taskId: 'task-2', dispatchId: 'd-2', parentPaneKey: 'tab-parent:0' }
        },
        true
      ),
      unread: true,
      latestTimestamp: 3500
    })
    const waitingThread = makeThread({
      paneKey: 'tab-wait:0',
      worktreeId: 'repo-1::/w',
      paneTitle: 'Approve migration',
      currentAgentState: 'waiting',
      unread: false,
      latestTimestamp: 500
    })
    const failedWt = makeWorktree({ id: 'repo-1::/f', repoId: 'repo-1' })
    const failedThread = makeThread({
      paneKey: 'tab-fail:0',
      worktreeId: 'repo-1::/f',
      worktree: failedWt,
      paneTitle: 'Build broke',
      latestEvent: makeEvent(
        failedWt,
        makeTab('tab-fail', failedWt.id),
        'tab-fail:0',
        { state: 'done', mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: 600 } },
        true
      ),
      unread: true,
      latestTimestamp: 600
    })
    const doneWt = makeWorktree({ id: 'repo-1::/d', repoId: 'repo-1', displayName: 'fix-bug' })
    const doneThread = makeThread({
      paneKey: 'tab-done:0',
      worktreeId: 'repo-1::/d',
      worktree: doneWt,
      displayName: 'fix-bug',
      paneTitle: 'Fix login redirect',
      latestEvent: makeEvent(
        doneWt,
        makeTab('tab-done', doneWt.id),
        'tab-done:0',
        { state: 'done' },
        true
      ),
      unread: true,
      latestTimestamp: 2000
    })
    const unconfirmedWt = makeWorktree({ id: 'repo-1::/u', repoId: 'repo-1' })
    const unconfirmedThread = makeThread({
      paneKey: 'tab-unconfirmed:0',
      worktreeId: 'repo-1::/u',
      worktree: unconfirmedWt,
      paneTitle: 'Unconfirmed run',
      latestEvent: makeEvent(
        unconfirmedWt,
        makeTab('tab-unconfirmed', unconfirmedWt.id),
        'tab-unconfirmed:0',
        {
          state: 'done',
          mainAgent: { state: 'done', outcome: 'unconfirmed', stateStartedAt: 1500 }
        },
        true
      ),
      unread: true,
      latestTimestamp: 1500
    })
    // Same workspace has both an unread done pane and a working pane: both must appear independently.
    const workingSibling = makeThread({
      paneKey: 'tab-done:1',
      worktreeId: 'repo-1::/d',
      displayName: 'fix-bug',
      paneTitle: 'Run tests',
      currentAgentState: 'working',
      latestTimestamp: 2500
    })

    const snapshot = buildMenuBarActivitySnapshot({
      threads: [
        parent,
        liveChild,
        finishedChild,
        waitingThread,
        failedThread,
        doneThread,
        unconfirmedThread,
        workingSibling
      ],
      bots: [],
      defaultHostId: LOCAL_EXECUTION_HOST_ID
    })

    expect(snapshot.unread.map((i) => [i.title, i.status])).toEqual([
      ['Approve migration', 'needs-you'],
      ['Build broke', 'failed'],
      ['Fix login redirect', 'done'],
      ['Unconfirmed run', 'unread']
    ])
    expect(snapshot.unreadTotal).toBe(4)
    expect(snapshot.workingTotal).toBe(3)
    expect(snapshot.working.map((i) => i.title)).toEqual([
      'Live dispatched worker',
      'Run tests',
      'Coordinator'
    ])
  })

  it('caps both Unread and Working sections cleanly while preserving exact totals', () => {
    const unreadThreads = Array.from({ length: 12 }, (_, index) => {
      const wt = makeWorktree({ id: `repo-1::/u-${index}`, repoId: 'repo-1' })
      const paneKey = `tab-u-${index}:0`
      return makeThread({
        paneKey,
        worktreeId: wt.id,
        worktree: wt,
        paneTitle: `Unread ${index}`,
        unread: true,
        latestEvent: makeEvent(
          wt,
          makeTab(`tab-u-${index}`, wt.id),
          paneKey,
          { state: 'done' },
          true
        ),
        latestTimestamp: 1000 + index
      })
    })
    const workingThreads = Array.from({ length: 11 }, (_, index) =>
      makeThread({
        paneKey: `tab-w-${index}:0`,
        worktreeId: `repo-1::/w-${index}`,
        paneTitle: `Working ${index}`,
        currentAgentState: 'working',
        latestTimestamp: 2000 + index
      })
    )

    const snapshot = buildMenuBarActivitySnapshot({
      threads: [...unreadThreads, ...workingThreads],
      bots: [],
      defaultHostId: LOCAL_EXECUTION_HOST_ID
    })

    expect(snapshot.unreadTotal).toBe(12)
    expect(snapshot.unread).toHaveLength(MAX_MENU_BAR_ACTIVITY_ITEMS_PER_SECTION)
    expect(snapshot.unread[0]?.title).toBe('Unread 11')

    expect(snapshot.workingTotal).toBe(11)
    expect(snapshot.working).toHaveLength(MAX_MENU_BAR_ACTIVITY_ITEMS_PER_SECTION)
    expect(snapshot.working[0]?.title).toBe('Working 10')
  })
})
