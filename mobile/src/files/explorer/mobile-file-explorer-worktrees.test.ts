import { describe, expect, it } from 'vitest'
import {
  collectBotExplorerWorktrees,
  folderWorkspaceHandle,
  resolveSelectedWorktree,
  worktreeHandlesMatch,
  worktreeRememberId,
  HOME_WORKTREE_ID
} from './mobile-file-explorer-worktrees'
import type { BotChatTreeChat, BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'

function worker(
  overrides: Partial<BotChatTreeWorker> & Pick<BotChatTreeWorker, 'key'>
): BotChatTreeWorker {
  return {
    title: 'A worker',
    state: 'done',
    startedAt: 0,
    ...overrides
  }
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
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0,
    ...overrides
  }
}

describe('folderWorkspaceHandle', () => {
  it('prefixes a bare folder workspace id', () => {
    expect(folderWorkspaceHandle('fw-1')).toBe('folder:fw-1')
  })

  it('keeps an already-prefixed id', () => {
    expect(folderWorkspaceHandle('folder:fw-1')).toBe('folder:fw-1')
  })
})

describe('worktreeRememberId', () => {
  it('is stable and never the id itself', () => {
    const id = '/home/me/worktrees/secret-repo'
    expect(worktreeRememberId(id)).toBe(worktreeRememberId(id))
    expect(worktreeRememberId(id)).not.toContain('/')
    expect(worktreeRememberId(id)).not.toBe(id)
  })

  it('differs for different worktrees', () => {
    expect(worktreeRememberId('/repo/a')).not.toBe(worktreeRememberId('/repo/b'))
  })
})

describe('worktreeHandlesMatch', () => {
  it('matches identical handles', () => {
    expect(worktreeHandlesMatch('repo-1::/w/a', 'repo-1::/w/a')).toBe(true)
  })

  it('matches a repo-qualified id to its bare path', () => {
    expect(worktreeHandlesMatch('repo-1::/w/a', '/w/a')).toBe(true)
  })

  it('matches an `id:` session handle to the same checkout', () => {
    expect(worktreeHandlesMatch('id:abc123::/w/a', 'repo-1::/w/a')).toBe(true)
  })

  it('does not match different checkouts', () => {
    expect(worktreeHandlesMatch('repo-1::/w/a', 'repo-1::/w/b')).toBe(false)
    expect(worktreeHandlesMatch('/w/a', '/w/b')).toBe(false)
  })

  it('matches folder handles only by themselves', () => {
    expect(worktreeHandlesMatch('folder:fw-1', 'folder:fw-1')).toBe(true)
    expect(worktreeHandlesMatch('folder:fw-1', 'folder:fw-2')).toBe(false)
    expect(worktreeHandlesMatch('folder:fw-1', '/w/fw-1')).toBe(false)
  })
})

describe('collectBotExplorerWorktrees', () => {
  it('offers the folder workspace first, remembered as home', () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [],
      folderWorkspaceId: 'fw-1'
    })
    expect(worktrees).toEqual([{ id: 'home', worktreeId: 'folder:fw-1', name: '', home: true }])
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
      id: worktreeRememberId('/repo/wt-a'),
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
      {
        id: worktreeRememberId('/repo/wt-a'),
        worktreeId: '/repo/wt-a',
        name: 'First',
        branch: 'one',
        unreachable: undefined
      }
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
    expect(worktrees).toEqual([{ id: 'home', worktreeId: 'folder:fw-1', name: '', home: true }])
  })

  it("keeps the session's worktree even when no worker names it", () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [],
      folderWorkspaceId: 'fw-1',
      fallbackWorktreeId: '/repo/session-wt'
    })
    expect(worktrees[1]).toEqual({
      id: worktreeRememberId('/repo/session-wt'),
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
      {
        id: worktreeRememberId('/repo/wt-a'),
        worktreeId: '/repo/wt-a',
        name: 'Session work',
        branch: undefined,
        unreachable: undefined
      }
    ])
  })
})

describe("collectBotExplorerWorktrees with the host's live list", () => {
  const live = [
    {
      id: 'repo-1::/repo/kept',
      path: '/repo/kept',
      displayName: '',
      branch: 'feat/kept'
    },
    {
      id: 'repo-2::/repo/named',
      path: '/repo/named',
      displayName: 'Custom name',
      branch: undefined
    }
  ]

  it('drops worktree rows the host no longer holds', () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [
        chat({
          running: [
            worker({ key: 'w1', worktreeId: 'repo-1::/repo/gone' }),
            worker({ key: 'w2', worktreeId: 'repo-1::/repo/kept', branch: 'feat/kept' })
          ]
        })
      ],
      folderWorkspaceId: 'fw-1',
      live
    })
    expect(worktrees.map((worktree) => worktree.worktreeId)).toEqual([
      'folder:fw-1',
      'repo-1::/repo/kept'
    ])
  })

  it('never adds workspaces the bot has no work in', () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [],
      folderWorkspaceId: 'fw-1',
      live
    })
    expect(worktrees.map((worktree) => worktree.worktreeId)).toEqual(['folder:fw-1'])
  })

  it('names rows after the workspace, not the chat work', () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [
        chat({
          running: [
            worker({
              key: 'w1',
              title: '项目 openid-connect-proxy（…',
              worktreeId: 'repo-1::/repo/kept'
            })
          ]
        })
      ],
      folderWorkspaceId: 'fw-1',
      live
    })
    expect(worktrees[1]?.name).toBe('feat/kept')
    expect(worktrees[1]?.path).toBe('/repo/kept')
    const named = collectBotExplorerWorktrees({
      chats: [chat({ running: [worker({ key: 'w1', worktreeId: 'repo-2::/repo/named' })] })],
      folderWorkspaceId: 'fw-1',
      live
    })
    expect(named[1]?.name).toBe('Custom name')
  })

  it('names a display-nameless, branchless row after its folder', () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [chat({ running: [worker({ key: 'w1', worktreeId: 'repo-1::/repo/kept' })] })],
      folderWorkspaceId: 'fw-1',
      live: [{ id: 'repo-1::/repo/kept', path: '/repo/kept', displayName: '', branch: undefined }]
    })
    expect(worktrees[1]?.name).toBe('kept')
  })

  it("keeps an out-of-contact worker's row, dimmed, alongside the proven rows", () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [
        chat({
          running: [
            worker({ key: 'w1', state: 'unreachable', worktreeId: 'repo-1::/repo/lost' }),
            worker({ key: 'w2', worktreeId: 'repo-1::/repo/kept' })
          ]
        })
      ],
      folderWorkspaceId: 'fw-1',
      live
    })
    const lost = worktrees.find((worktree) => worktree.worktreeId === 'repo-1::/repo/lost')
    expect(lost?.unreachable).toBe(true)
    expect(worktrees.some((worktree) => worktree.worktreeId === 'repo-1::/repo/kept')).toBe(true)
  })

  it('proves a session worktree the host still lists, naming it like the rest', () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [],
      folderWorkspaceId: 'fw-1',
      fallbackWorktreeId: '/repo/kept',
      live
    })
    const session = worktrees.find((worktree) => worktree.worktreeId === 'repo-1::/repo/kept')
    expect(session?.name).toBe('feat/kept')
    expect(session?.path).toBe('/repo/kept')
    expect(resolveSelectedWorktree(undefined, worktrees, '/repo/kept')).toBe('repo-1::/repo/kept')
  })

  it("collects an automation run chat's workspace, named and proven like the rest", () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [
        chat({
          title: 'Feat ai table task',
          run: { automationId: 'a1', runId: 'r1', worktreeId: 'repo-1::/repo/kept' }
        }),
        chat({
          title: 'Review report digest commits',
          run: { automationId: 'a2', runId: 'r2', worktreeId: '/repo/named' }
        })
      ],
      folderWorkspaceId: 'fw-1',
      live
    })
    const kept = worktrees.find((worktree) => worktree.worktreeId === 'repo-1::/repo/kept')
    expect(kept?.name).toBe('feat/kept')
    expect(kept?.path).toBe('/repo/kept')
    // A bare-path handle proves against the catalog row naming the same checkout.
    const raw = worktrees.find((worktree) => worktree.worktreeId === 'repo-2::/repo/named')
    expect(raw?.name).toBe('Custom name')
  })

  it('drops an automation run chat whose workspace the host tore down', () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [
        chat({
          title: 'Feat ai table task',
          run: { automationId: 'a1', runId: 'r1', worktreeId: 'repo-1::/repo/gone' }
        })
      ],
      folderWorkspaceId: 'fw-1',
      live
    })
    expect(worktrees.map((worktree) => worktree.worktreeId)).toEqual(['folder:fw-1'])
  })

  it("keeps a remote worker's row the local catalog cannot prove", () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [
        chat({
          running: [
            worker({
              key: 'w1',
              hostId: 'runtime:other-machine',
              worktreeId: 'repo-1::/repo/remote'
            })
          ]
        })
      ],
      folderWorkspaceId: 'fw-1',
      live
    })
    const remote = worktrees.find((worktree) => worktree.worktreeId === 'repo-1::/repo/remote')
    expect(remote).toBeDefined()
    expect(remote?.unreachable).toBeUndefined()
  })

  it('leaves a session worktree the host no longer lists out of the list', () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [],
      folderWorkspaceId: 'fw-1',
      fallbackWorktreeId: 'repo-1::/repo/gone',
      live
    })
    expect(worktrees.some((worktree) => worktree.worktreeId === 'repo-1::/repo/gone')).toBe(false)
    expect(resolveSelectedWorktree(undefined, worktrees, 'repo-1::/repo/gone')).toBe('folder:fw-1')
  })

  it("keeps an automation run chat's workspace by its title before the catalog answers", () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [
        chat({
          title: 'Feat ai table task',
          run: { automationId: 'a1', runId: 'r1', worktreeId: 'repo-1::/repo/kept' }
        })
      ],
      folderWorkspaceId: 'fw-1'
    })
    expect(worktrees[1]).toMatchObject({
      worktreeId: 'repo-1::/repo/kept',
      name: 'Feat ai table task'
    })
  })
})

describe('resolveSelectedWorktree', () => {
  const worktrees = collectBotExplorerWorktrees({
    chats: [chat({ running: [worker({ key: 'w1', worktreeId: '/repo/wt-a' })] })],
    folderWorkspaceId: 'fw-1',
    fallbackWorktreeId: '/repo/session-wt'
  })

  it('resolves the remembered pick to its worktree', () => {
    const remembered = worktrees[1]?.id
    expect(resolveSelectedWorktree(remembered, worktrees, '/repo/session-wt')).toBe('/repo/wt-a')
  })

  it('falls back to the session worktree when the remembered pick left the list', () => {
    expect(resolveSelectedWorktree('wt-gone', worktrees, '/repo/session-wt')).toBe(
      '/repo/session-wt'
    )
  })

  it('falls back to the session worktree when nothing was remembered', () => {
    expect(resolveSelectedWorktree(undefined, worktrees, '/repo/session-wt')).toBe(
      '/repo/session-wt'
    )
  })

  it('resolves the home stand-in to the folder workspace', () => {
    expect(resolveSelectedWorktree(HOME_WORKTREE_ID, worktrees, '/repo/session-wt')).toBe(
      'folder:fw-1'
    )
  })

  it('matches the session worktree across handle forms', () => {
    const listed = collectBotExplorerWorktrees({
      chats: [],
      folderWorkspaceId: 'fw-1',
      fallbackWorktreeId: 'repo-1::/repo/session-wt'
    })
    expect(resolveSelectedWorktree(undefined, listed, '/repo/session-wt')).toBe(
      'repo-1::/repo/session-wt'
    )
  })

  it('falls back to the first row when the session worktree is not listed', () => {
    expect(resolveSelectedWorktree(undefined, worktrees, '/repo/unlisted')).toBe('folder:fw-1')
  })

  it('keeps the session worktree when the list is empty', () => {
    expect(resolveSelectedWorktree(undefined, [], '/repo/session-wt')).toBe('/repo/session-wt')
  })
})

describe('collectBotExplorerWorktrees catalog-backed unreachable', () => {
  const live = [
    { id: 'repo-1::/repo/kept', path: '/repo/kept', displayName: '', branch: undefined }
  ]

  it("keeps a catalog-backed worker's unreachable state on the proven row", () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [
        chat({
          // A terminal census failure leaves the worker unreachable; the checkout is still listed.
          running: [worker({ key: 'w1', state: 'unreachable', worktreeId: 'repo-1::/repo/kept' })]
        })
      ],
      folderWorkspaceId: 'fw-1',
      live
    })
    const kept = worktrees.find((worktree) => worktree.worktreeId === 'repo-1::/repo/kept')
    expect(kept?.unreachable).toBe(true)
  })

  it('keeps a reachable catalog-backed worker enabled', () => {
    const worktrees = collectBotExplorerWorktrees({
      chats: [chat({ running: [worker({ key: 'w1', worktreeId: 'repo-1::/repo/kept' })] })],
      folderWorkspaceId: 'fw-1',
      live
    })
    const kept = worktrees.find((worktree) => worktree.worktreeId === 'repo-1::/repo/kept')
    expect(kept?.unreachable ?? false).toBe(false)
  })
})
