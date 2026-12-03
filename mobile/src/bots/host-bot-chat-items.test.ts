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

describe('hostBotChatItems', () => {
  it('keeps an idle workspace from an unlisted chat reachable after its last active child loses focus', () => {
    const workspaceIds = Array.from({ length: 12 }, (_, i) => `idle-${i + 1}`)
    const draw = (childActive: boolean, steps: Record<string, number> = {}) => {
      const branches: HostBotWorkerBranch[] = ['mine', ...workspaceIds].map((id) => ({
        id,
        lines: id === 'idle-12' ? [item(id), item('child', childActive)] : [item(id)]
      }))
      return hostBotChatItems({
        tree: {
          chats: [chat('greeting', true, ['mine']), chat('elsewhere', false, [])],
          workspaceChats: {
            mine: 'greeting',
            ...Object.fromEntries(workspaceIds.map((id) => [id, 'elsewhere']))
          }
        },
        branches,
        home: item('home'),
        homeIdentity: 'home',
        hostKey: 'host',
        botId: 'agent',
        folds: { [botChatFoldKey('host', 'agent', 'greeting')]: 'open' },
        steps,
        dimmed: false
      })!
    }

    const focused = draw(true)
    expect(focused.find((entry) => entry.row.worktreeId === 'child')?.row.isActive).toBe(true)

    const unfocused = draw(false)
    expect(unfocused[0].view.botChat?.chat.chatId).toBe('greeting')
    expect(unfocused[1].row.worktreeId).toBe('mine')
    expect(unfocused[2].view.botWorkspaceCount).toBe(12)
    expect(unfocused.some((entry) => entry.row.worktreeId === 'idle-12')).toBe(false)
    const paging = unfocused.at(-1)!.view.botChatPaging
    expect(paging).toMatchObject({ hiddenWorkspaces: 4, expanded: false })

    const expanded = draw(false, { [paging!.stepsKey]: 1 })
    expect(expanded.slice(3, -1).map((entry) => entry.row.worktreeId)).toEqual([
      ...workspaceIds,
      'child'
    ])
  })
})
