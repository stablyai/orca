import { describe, expect, it } from 'vitest'
import { botChatFoldKey, type BotChatTreeChat } from '../../../src/shared/bots/bot-chat-tree'
import type { WorkspaceListItem } from '../worktree/workspace-list/workspace-list-types'
import { hostBotChatItems } from './host-bot-chat-items'
import type { HostBotWorkerBranch } from './host-bot-worker-lines'

function chat(chatId: string, tab: boolean, workers: string[]): BotChatTreeChat {
  return {
    chatId,
    title: chatId,
    origin: 'side',
    live: 'needs-you',
    lastActiveAt: 1,
    unread: false,
    closed: false,
    tab,
    running: workers.map((worktreeId) => ({
      key: worktreeId,
      title: worktreeId,
      state: 'running' as const,
      startedAt: 1,
      worktreeId
    })),
    runningTotal: workers.length,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }
}

const item = (worktreeId: string, isActive = false): WorkspaceListItem => ({
  row: {
    worktreeId,
    isActive,
    path: worktreeId,
    repoId: 'repo',
    repo: 'repo',
    branch: worktreeId,
    displayName: worktreeId,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null
  },
  view: {}
})

function items(activeId: string | null, closedWithChild = false): string[] {
  const branches: HostBotWorkerBranch[] = ['theirs', 'mine'].map((id) => ({
    id,
    lines: [item(id, id === activeId)]
  }))
  if (closedWithChild) {
    const local = item('theirs')
    branches[0].lines = [
      { ...local, row: { ...local.row, hostId: 'local' } },
      item('child', activeId === 'child')
    ]
    branches.push({
      id: 'theirs',
      lines: [{ ...local, row: { ...local.row, hostId: 'runtime:remote' } }]
    })
  }
  const result = hostBotChatItems({
    tree: {
      chats: [
        chat('greeting', true, ['mine']),
        closedWithChild
          ? { ...chat('elsewhere', false, []), closed: true, live: 'idle' }
          : chat('elsewhere', false, ['theirs'])
      ],
      workspaceChats: { mine: 'greeting', theirs: 'elsewhere' }
    },
    branches,
    home: item('home'),
    homeIdentity: 'home',
    hostKey: 'host',
    botId: 'agent',
    folds: { [botChatFoldKey('host', 'agent', 'greeting')]: 'open' },
    steps: {},
    dimmed: false
  })
  return (result ?? []).map((entry) => entry.view.botChat?.chat.chatId ?? entry.row.worktreeId)
}

describe('hostBotChatItems', () => {
  it('lists a running worker only under a listed chat', () => {
    expect(items(null)).toEqual(['greeting', 'mine'])
  })

  it('still shows the open workspace when no listed chat has it', () => {
    expect(items('theirs')).toEqual(['greeting', 'mine', 'theirs'])
  })

  it('keeps only the branch with the active worker child after its chat closes', () => {
    expect(items('child', true)).toEqual(['greeting', 'mine', 'theirs', 'child'])
    expect(items('mine', true)).toEqual(['greeting', 'mine'])
  })

  it('lists open read side chats older than Home Chat alongside Home Chat, while excluding closed or untabbed chats', () => {
    const result = hostBotChatItems({
      tree: {
        chats: [
          { ...chat('home-1', true, []), origin: 'home', live: 'idle', lastActiveAt: 500 },
          { ...chat('side-read', true, []), live: 'idle', unread: false, lastActiveAt: 100 },
          { ...chat('side-closed-tab', false, []), live: 'idle', unread: false, lastActiveAt: 400 },
          { ...chat('side-closed', true, []), closed: true, live: 'idle', lastActiveAt: 450 }
        ],
        workspaceChats: {}
      },
      branches: [],
      home: item('home'),
      homeIdentity: 'home',
      hostKey: 'host',
      botId: 'agent',
      folds: {},
      steps: {},
      dimmed: false
    })
    expect((result ?? []).map((entry) => entry.view.botChat?.chat.chatId)).toEqual([
      'home-1',
      'side-read'
    ])
  })

  it('keeps the worker in front visible under a folded idle chat with its tab open', () => {
    const idle = { ...chat('side', true, ['mine']), live: 'idle' as const }
    const result = hostBotChatItems({
      tree: { chats: [idle], workspaceChats: { mine: 'side' } },
      branches: [{ id: 'mine', lines: [item('mine', true)] }],
      home: item('home'),
      homeIdentity: 'home',
      hostKey: 'host',
      botId: 'agent',
      folds: {},
      steps: {},
      dimmed: false
    })
    const ids = (result ?? []).map(
      (entry) => entry.view.botChat?.chat.chatId ?? entry.row.worktreeId
    )
    expect(ids).toEqual(['mine', 'side'])
  })
})
