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

function items(activeId: string | null): string[] {
  const branches: HostBotWorkerBranch[] = ['theirs', 'mine'].map((id) => ({
    id,
    lines: [item(id, id === activeId)]
  }))
  const result = hostBotChatItems({
    tree: {
      chats: [chat('greeting', true, ['mine']), chat('elsewhere', false, ['theirs'])],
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
})
