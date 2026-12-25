// @vitest-environment happy-dom
// Guards STA-18288 (follow-up to #48722): a bot list waits on the older-chat clock only while some fold
// time is still ahead, so a Home-only list, or one whose fold times have all passed, holds no timer.
// Guards #62732 too: a clock tick that passes no fold time re-renders nothing, and workspace attention
// is read only once two or more chats are due, and then only under the due chats (and lines no chat
// claims).
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type * as StatusModule from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import type { BotChatTreeChat } from '../../../../../shared/bots/bot-chat-tree'
import type { BotSidebarChatView } from '../../../../../shared/bots/sidebar/bot-sidebar-tree'
import type { Worktree } from '../../../../../shared/worktree/types'
import { useBotSidebarOlderChats } from './use-bot-sidebar-older-chats'

/** Workspaces whose card status was read, in order. */
const statusReads: string[] = []

vi.mock(
  '@/components/sidebar/workspace-card/activity/use-worktree-activity-status',
  async (importOriginal) => {
    const actual = await importOriginal<typeof StatusModule>()
    return {
      ...actual,
      selectWorktreeActivityStatus: (
        ...args: Parameters<typeof actual.selectWorktreeActivityStatus>
      ) => {
        statusReads.push(args[1])
        return actual.selectWorktreeActivityStatus(...args)
      }
    }
  }
)

const NOW = 1_800_000_000_000
const HOUR = 3_600_000

function chat(chatId: string, extra: Partial<BotChatTreeChat>): BotChatTreeChat {
  return {
    chatId,
    title: chatId,
    origin: 'side',
    live: 'idle',
    lastActiveAt: NOW - HOUR,
    unread: false,
    closed: false,
    tab: true,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0,
    ...extra
  }
}

const BOT = { hostId: 'local', folderWorkspaceId: 'bot-home' } as const
const NO_WORKSPACES: Worktree[] = []
const NO_CHILDREN = new Map<string, Worktree[]>()
const NO_LINES = new Set<string>()
const NO_CHATS = {}

function viewsOf(chats: BotChatTreeChat[]): BotSidebarChatView<Worktree>[] {
  return chats.map((read) => ({
    chat: read,
    foldable: false,
    open: false,
    trailing: null,
    lines: [],
    paging: null,
    steps: 0
  }))
}

/** Mounts the list's hook with a stable input, counting its renders. */
function mount(
  chats: BotChatTreeChat[],
  workspaces: readonly Worktree[] = NO_WORKSPACES,
  workspaceChats: Readonly<Record<string, string>> = NO_CHATS
) {
  const input = {
    bot: BOT,
    changes: null,
    entryKey: 'bot',
    views: viewsOf(chats),
    readChats: chats,
    workspaces,
    workspaceChats,
    lineageChildrenByParentIdentity: NO_CHILDREN,
    liveLineIds: NO_LINES,
    activeLineId: null,
    reveal: null,
    front: null,
    fresh: true,
    held: false
  }
  const counter = { renders: 0 }
  const hook = renderHook(() => {
    counter.renders += 1
    return useBotSidebarOlderChats(input)
  })
  return { ...hook, counter }
}

/** Timers the list holds once mounted with these chats. */
function timersFor(chats: BotChatTreeChat[]): number {
  const { unmount } = mount(chats)
  const count = vi.getTimerCount()
  unmount()
  return count
}

const MINUTE = 60_000
const CLOCK_MS = 5 * MINUTE

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  statusReads.length = 0
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('holds no clock without a fold time ahead, and one while a fold time is ahead', () => {
  expect(timersFor([chat('home', { origin: 'home' })])).toBe(0)
  expect(timersFor([chat('old', { lastActiveAt: NOW - 48 * HOUR })])).toBe(0)
  expect(timersFor([chat('recent', {})])).toBe(1)
})

it('re-renders nothing on a clock tick that passes no fold time, and once on the tick that passes one', () => {
  // First fold time 7 minutes ahead, the next 30.
  const { counter, result } = mount([
    chat('soon', { lastActiveAt: NOW - 24 * HOUR + 7 * MINUTE }),
    chat('later', { lastActiveAt: NOW - 24 * HOUR + 30 * MINUTE })
  ])
  const mounted = counter.renders

  act(() => {
    vi.advanceTimersByTime(CLOCK_MS)
  })
  expect(counter.renders).toBe(mounted)

  // This tick passes the 7-minute fold time: one render. One due chat alone never folds.
  act(() => {
    vi.advanceTimersByTime(CLOCK_MS)
  })
  expect(counter.renders).toBe(mounted + 1)
  expect(result.current.older).toEqual([])
})

/** A line the bot's chats can claim, its path unique so no two lines share a workspace. */
function line(name: string): Worktree {
  return makeWorktree({ id: `repo-1::/${name}`, repoId: 'repo-1', path: `/${name}` })
}

it('reads workspace attention only once two chats are due, and only under due chats and unclaimed lines', () => {
  const lines = ['due-1', 'due-2', 'recent', 'free'].map(line)
  const workspaceChats = {
    'repo-1::/due-1': 'due-1',
    'repo-1::/due-2': 'due-2',
    'repo-1::/recent': 'recent'
  }
  const due = (chatId: string): BotChatTreeChat => chat(chatId, { lastActiveAt: NOW - 48 * HOUR })

  // One chat due: nothing can fold, so no workspace is read.
  mount([due('due-1'), chat('due-2', {}), chat('recent', {})], lines, workspaceChats).unmount()
  expect(statusReads).toEqual([])

  // Two due: their lines and the line no chat claims are read, never the recent chat's.
  const { result } = mount([due('due-1'), due('due-2'), chat('recent', {})], lines, workspaceChats)
  expect([...new Set(statusReads)].sort()).toEqual([
    'repo-1::/due-1',
    'repo-1::/due-2',
    'repo-1::/free'
  ])
  expect(result.current.older.map((view) => view.chat.chatId)).toEqual(['due-1', 'due-2'])
})
