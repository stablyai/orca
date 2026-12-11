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

  // #63164: a read side chat older than Home still lists while its tab is open.
  it('lists an idle, read side chat whose tab is open', () => {
    const idle = { ...chat('side', true, []), live: 'idle' as const, lastActiveAt: 1 }
    const home = { ...chat('home', true, ['mine']), origin: 'home' as const, lastActiveAt: 9 }
    const result = hostBotChatItems({
      tree: { chats: [home, idle], workspaceChats: { mine: 'home' } },
      branches: [{ id: 'mine', lines: [item('mine')] }],
      home: item('home'),
      homeIdentity: 'home',
      hostKey: 'host',
      botId: 'agent',
      folds: {},
      steps: {},
      dimmed: false
    })
    const ids = (result ?? []).flatMap((entry) =>
      entry.view.botChat ? [entry.view.botChat.chat.chatId] : []
    )
    expect(ids).toContain('side')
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
