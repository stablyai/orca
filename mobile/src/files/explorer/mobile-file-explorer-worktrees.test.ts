import { describe, expect, it } from 'vitest'
import {
  collectBotExplorerWorktrees,
  folderWorkspaceHandle
} from './mobile-file-explorer-worktrees'
import type { BotChatTreeChat, BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'

function worker(overrides: Partial<BotChatTreeWorker> & Pick<BotChatTreeWorker, 'key'>) {
  return {
    title: 'A worker',
    state: 'done',
    startedAt: 0,
    ...overrides
  } as BotChatTreeWorker
}

function chat(overrides: Partial<BotChatTreeChat>): BotChatTreeChat {
  return {
    chatId: 'c1',
    title: 'Chat',
    origin: 'home',
    live: 'idle',
    lastActiveAt: 0,
    unread: false,
    closed: false,
    running: [],
    finished: [],
    ...overrides
  } as BotChatTreeChat
}

describe('folderWorkspaceHandle', () => {
  it('prefixes a bare folder workspace id', () => {
    expect(folderWorkspaceHandle('fw-1')).toBe('folder:fw-1')
  })

  it('keeps an already-prefixed id', () => {
    expect(folderWorkspaceHandle('folder:fw-1')).toBe('folder:fw-1')
  })
})

describe('collectBotExplorerWorktrees', () => {
  it('offers the folder workspace first, named home', () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [],
      folderWorkspaceId: 'fw-1'
    })
    expect(worktrees).toEqual([{ worktreeId: 'folder:fw-1', name: 'home', home: true }])
  })

  it('collects running and finished workers in first-seen order', () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [
        chat({
          running: [worker({ key: 'w1', worktreeId: '/repo/wt-a', branch: 'feat/a' })],
          finished: [worker({ key: 'w2', worktreeId: '/repo/wt-b', branch: 'fix/b' })]
        }),
        chat({
          running: [worker({ key: 'w3', worktreeId: '/repo/wt-c' })]
        })
      ],
      folderWorkspaceId: 'fw-1'
    })
    expect(worktrees.map((worktree) => worktree.worktreeId)).toEqual([
      'folder:fw-1',
      '/repo/wt-a',
      '/repo/wt-b',
      '/repo/wt-c'
    ])
    expect(worktrees[1]).toEqual({
      worktreeId: '/repo/wt-a',
      name: 'A worker',
      branch: 'feat/a',
      unreachable: undefined
    })
  })

  it('names a worker row after its folder when the title is blank', () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [chat({ running: [worker({ key: 'w1', title: '  ', worktreeId: '/repo/wt-a' })] })]
    })
    expect(worktrees[0]?.name).toBe('wt-a')
  })

  it('deduplicates by worktree id, keeping the first title and branch', () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [
        chat({
          running: [
            worker({ key: 'w1', title: 'First', worktreeId: '/repo/wt-a', branch: 'one' }),
            worker({ key: 'w2', title: 'Second', worktreeId: '/repo/wt-a', branch: 'two' })
          ]
        })
      ]
    })
    expect(worktrees).toEqual([
      { worktreeId: '/repo/wt-a', name: 'First', branch: 'one', unreachable: undefined }
    ])
  })

  it('marks only unreachable workers', () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [
        chat({
          running: [
            worker({ key: 'w1', state: 'unreachable', worktreeId: '/repo/wt-a' }),
            worker({ key: 'w2', state: 'running', worktreeId: '/repo/wt-b' }),
            worker({ key: 'w3', state: 'failed', worktreeId: '/repo/wt-c' })
          ]
        })
      ]
    })
    expect(worktrees.map((worktree) => worktree.unreachable ?? false)).toEqual([true, false, false])
  })

  it('skips workers without a worktree', () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [chat({ running: [worker({ key: 'w1' })] })]
    })
    expect(worktrees).toEqual([])
  })

  it('deduplicates a worker against the folder workspace handle', () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [
        chat({ running: [worker({ key: 'w1', title: 'Home work', worktreeId: 'folder:fw-1' })] })
      ],
      folderWorkspaceId: 'fw-1'
    })
    expect(worktrees).toEqual([{ worktreeId: 'folder:fw-1', name: 'home', home: true }])
  })

  it("keeps the session's worktree even when no worker names it", () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [],
      folderWorkspaceId: 'fw-1',
      fallbackWorktreeId: '/repo/session-wt'
    })
    expect(worktrees[1]).toEqual({
      worktreeId: '/repo/session-wt',
      name: 'session-wt',
      unreachable: undefined
    })
  })

  it('does not duplicate a fallback the list already holds', () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [
        chat({ running: [worker({ key: 'w1', title: 'Session work', worktreeId: '/repo/wt-a' })] })
      ],
      fallbackWorktreeId: '/repo/wt-a'
    })
    expect(worktrees).toEqual([
      { worktreeId: '/repo/wt-a', name: 'Session work', branch: undefined, unreachable: undefined }
    ])
  })
})
