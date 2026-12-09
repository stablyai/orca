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
  it('lists a hidden chat with workspaces, its worktree line after its chat', () => {
    expect(items(null)).toEqual(['greeting', 'mine', 'elsewhere', 'theirs'])
  })

  it('lists the workspace under its chat even when that chat was hidden', () => {
    expect(items('theirs')).toEqual(['greeting', 'mine', 'elsewhere', 'theirs'])
  })

  it('keeps only the branch with the active worker child after its chat closes', () => {
    expect(items('child', true)).toEqual(['greeting', 'mine', 'theirs', 'child'])
    expect(items('mine', true)).toEqual(['greeting', 'mine'])
  })
})
