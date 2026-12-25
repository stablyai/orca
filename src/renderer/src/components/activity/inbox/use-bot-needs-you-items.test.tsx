// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BOTS_CHANGED_EVENT } from '@/lib/bots-changed-window-event'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import type { BotItemsListRead } from '../../../../../shared/bots/bot-item-schema'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { botThreadOpenRevision } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import type { BotItemsNeedingYou } from './ActivityInboxBotRows'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { THREADS } from '../sidebar/activity-inbox-v1-data-fixture'

const rpc = vi.hoisted(
  (): {
    calls: { botId: string; method: string; params: Record<string, unknown> }[]
    handler:
      | ((
          bot: { hostId: string; id: string },
          method: string,
          params: Record<string, unknown>
        ) => Promise<BotItemsListRead>)
      | null
  } => ({ calls: [], handler: null })
)

const actions = vi.hoisted(
  (): {
    openedItems: { botId: string; uid: string }[]
    rightSidebarTab: string | null
    rightSidebarOpen: boolean
    ownedHere: boolean
    activeWorktreeId: string | null
  } => ({
    openedItems: [],
    rightSidebarTab: null,
    rightSidebarOpen: false,
    ownedHere: true,
    activeWorktreeId: null
  })
)

vi.mock('@/lib/bot-hosts', () => ({
  botRefKey: (ref: { hostId: string; id: string }) => `${ref.hostId}\u0000${ref.id}`,
  botTarget: (ref: { hostId: string }) => ({ kind: 'host', hostId: ref.hostId }),
  callBotRpc: (
    bot: { hostId: string; id: string },
    method: string,
    params: Record<string, unknown>
  ) => {
    rpc.calls.push({ botId: bot.id, method, params })
    if (!rpc.handler) {
      return Promise.resolve({ items: [], counts: {}, seenEventId: 'e1' })
    }
    return rpc.handler(bot, method, params)
  }
}))

vi.mock('@/components/bots/items/bot-item-open', () => ({
  openBotItem: (bot: { id: string }, uid: string) => {
    actions.openedItems.push({ botId: bot.id, uid })
  }
}))

vi.mock('@/lib/workspace/ownership/window-ownership-client', () => ({
  isWorkspaceOwnedByThisWindow: () => actions.ownedHere
}))

vi.mock('@/components/bots/items/use-bot-items-seen-mark', () => ({
  useBotItemsSeenMark: () => 'e1'
}))

const itemsCache = vi.hoisted(
  (): {
    landed: boolean
    items: BotItem[] | null
  } => ({ landed: false, items: null })
)

vi.mock('@/components/bots/items/use-bot-items', () => ({
  botItemsLastRead: () => itemsCache.items,
  botItemLastRead: (_bot: { id: string }, uid: string) =>
    itemsCache.items?.find((item) => item.uid === uid) ?? null,
  isBotItemsReadLanded: () => itemsCache.landed
}))

vi.mock('@/lib/bot-catalog-snapshot', () => ({
  readBots: () => [],
  readBotHostState: () => 'live',
  readBotNeedsYouOthersLast: () => 5,
  subscribeToBotChanges: () => () => {}
}))

vi.mock('@/store', () => {
  const state = {
    get activeWorktreeId() {
      return actions.activeWorktreeId
    },
    activeWorkspaceExecutionHostId: 'local',
    activeView: 'terminal',
    groupsByWorktree: {},
    activeGroupIdByWorktree: {},
    unifiedTabsByWorktree: {},
    agentStatusByPaneKey: new Map(),
    folderWorkspaces: [],
    setRightSidebarTab: (tab: string) => {
      actions.rightSidebarTab = tab
    },
    setRightSidebarOpen: (open: boolean) => {
      actions.rightSidebarOpen = open
    }
  }
  const useAppStore = Object.assign((selector: (s: typeof state) => unknown) => selector(state), {
    getState: () => state,
    subscribe: () => () => {}
  })
  return { useAppStore }
})

const { ActivityInboxBotItemsReader } = await import('./ActivityInboxBotRows')
const { ActivityInboxEntryRow } = await import('./activity-inbox-entries')
const { isBotNeedsYouItemsReadCurrent } = await import('./use-bot-needs-you-items')

let nextBotSeq = 1
function makeBot(suffix = `${nextBotSeq++}`): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests read only these Bot fields.
  return {
    id: `bot-${suffix}`,
    hostId: 'local',
    name: `Bot ${suffix}`,
    folderWorkspaceId: `fw-${suffix}`,
    chatSessionId: `chat-${suffix}`,
    itemsStale: null,
    handedPairedWorkspaces: []
  } as unknown as Bot
}

function makeItem(number: number, overrides: Partial<BotItem> = {}): BotItem {
  return makeTestBotItem(number, {
    uid: `item-${number}`,
    status: 'needs_you',
    snoozedUntil: null,
    lastActivityAt: 1_800_000_000_000 + number,
    othersLastEventId: `e${number}`,
    lastEventId: `e${number}`,
    ...overrides
  })
}

function makeBotChatEntry(bot: Bot, chatId: string): ActivityInboxEntry {
  const base = THREADS[2]
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  const thread: AgentPaneThread = {
    ...base,
    paneKey: `pane-${chatId}`,
    tab: { ...base.tab, id: structuredAgentSessionTabId(chatId) },
    worktree: { ...base.worktree, id: worktreeId, hostId: bot.hostId }
  }
  return {
    kind: 'agent',
    key: `agent:${thread.paneKey}`,
    at: thread.latestTimestamp,
    thread,
    ask: false,
    read: false,
    bot
  }
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  rpc.calls = []
  rpc.handler = null
  actions.openedItems = []
  actions.rightSidebarTab = null
  actions.rightSidebarOpen = false
  actions.ownedHere = true
  actions.activeWorktreeId = null
  itemsCache.landed = false
  itemsCache.items = null
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('use-bot-needs-you-items and ActivityInboxBotItemsReader', () => {
  it('calls bots.items.owner.list with needsYouOnly + summary and never pages closed items even on older hosts', async () => {
    const bot = makeBot()
    const needsYou = makeItem(1, { status: 'needs_you' })
    const working = makeItem(2, { status: 'working' })
    const done = makeItem(3, { status: 'done' })
    // Simulate an older host ignoring needsYouOnly and returning non-needs-you items + nextClosedCursor.
    rpc.handler = async () => ({
      items: [needsYou, working, done],
      counts: { needs_you: 1, working: 1, done: 50 },
      seenEventId: 'e3',
      nextClosedCursor: '1800000000003:3'
    })

    const onItems = vi.fn<(key: string, value: BotItemsNeedingYou | undefined) => void>()
    render(<ActivityInboxBotItemsReader bot={bot} onItems={onItems} />)

    await waitFor(() => {
      const report = onItems.mock.calls.at(-1)?.[1]
      expect(report?.landed).toBe(true)
      expect(report?.items).toEqual([needsYou])
    })

    expect(rpc.calls).toEqual([
      {
        botId: bot.id,
        method: 'bots.items.owner.list',
        params: { botId: bot.id, summary: true, needsYouOnly: true }
      }
    ])
    // Never issues closedCursor / closedOnly follow-up calls.
    expect(rpc.calls.every((call) => !('closedCursor' in call.params))).toBe(true)
    const report = onItems.mock.calls.at(-1)?.[1]
    expect(report?.source).toBeTruthy()
    expect(isBotNeedsYouItemsReadCurrent(bot, report!.source!)).toBe(true)
  })

  it('shares one read per bot between ActivityInbox and ActivityInboxUnreadMarkPruner without re-reading on unmount', async () => {
    const bot = makeBot()
    const needsYou = makeItem(10, { status: 'needs_you' })
    rpc.handler = async () => ({ items: [needsYou], counts: {}, seenEventId: 'e10' })

    const inboxReports = vi.fn<(key: string, value: BotItemsNeedingYou | undefined) => void>()
    const prunerReports = vi.fn<(key: string, value: BotItemsNeedingYou | undefined) => void>()

    const view = render(
      <>
        <ActivityInboxBotItemsReader bot={bot} onItems={inboxReports} />
        <ActivityInboxBotItemsReader
          bot={bot}
          onItems={prunerReports}
          offerRetry={false}
          rereadHeld={false}
        />
      </>
    )

    await waitFor(() => {
      expect(inboxReports.mock.calls.at(-1)?.[1]?.landed).toBe(true)
      expect(prunerReports.mock.calls.at(-1)?.[1]?.landed).toBe(true)
    })

    // Both readers shared a single RPC and identical source read.
    expect(rpc.calls).toHaveLength(1)
    const inboxSource = inboxReports.mock.calls.at(-1)?.[1]?.source
    const prunerSource = prunerReports.mock.calls.at(-1)?.[1]?.source
    expect(inboxSource).toBe(prunerSource)
    expect(isBotNeedsYouItemsReadCurrent(bot, prunerSource!)).toBe(true)

    // Closing ActivityInbox leaves the pruner holding the same read with zero extra RPCs.
    view.rerender(
      <ActivityInboxBotItemsReader
        bot={bot}
        onItems={prunerReports}
        offerRetry={false}
        rereadHeld={false}
      />
    )
    await act(async () => {
      await Promise.resolve()
    })
    expect(rpc.calls).toHaveLength(1)
    expect(isBotNeedsYouItemsReadCurrent(bot, prunerSource!)).toBe(true)
  })

  it('re-reads named items on items notices with needsYouOnly and ignores workers notices', async () => {
    vi.useFakeTimers()
    try {
      const bot = makeBot()
      const item1 = makeItem(1, { status: 'needs_you' })
      const item2 = makeItem(2, { status: 'needs_you' })
      rpc.handler = async (_bot, _method, params) => {
        if (Array.isArray(params.uids)) {
          // item1 left needs_you -> host returns empty items for uids: ['item-1']
          return { items: [], counts: {}, seenEventId: 'e5' }
        }
        return { items: [item1, item2], counts: {}, seenEventId: 'e2' }
      }

      const onItems = vi.fn<(key: string, value: BotItemsNeedingYou | undefined) => void>()
      render(<ActivityInboxBotItemsReader bot={bot} onItems={onItems} />)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10)
      })
      expect(onItems.mock.calls.at(-1)?.[1]?.items).toEqual([item1, item2])
      expect(rpc.calls).toHaveLength(1)

      // Worker-only notice must not trigger a re-read.
      await act(async () => {
        window.dispatchEvent(
          new CustomEvent(BOTS_CHANGED_EVENT, {
            detail: { hostId: bot.hostId, scope: { botIds: [bot.id], kinds: ['workers'] } }
          })
        )
        await vi.advanceTimersByTimeAsync(600)
      })
      expect(rpc.calls).toHaveLength(1)

      // Items notice naming item-1 triggers a uids + needsYouOnly read and drops item-1.
      await act(async () => {
        window.dispatchEvent(
          new CustomEvent(BOTS_CHANGED_EVENT, {
            detail: {
              hostId: bot.hostId,
              scope: { botIds: [bot.id], kinds: ['items'], itemUids: { [bot.id]: [item1.uid] } }
            }
          })
        )
        await vi.advanceTimersByTimeAsync(600)
      })
      expect(rpc.calls).toHaveLength(2)
      expect(rpc.calls[1]?.params).toEqual({
        botId: bot.id,
        summary: true,
        needsYouOnly: true,
        uids: [item1.uid]
      })
      expect(onItems.mock.calls.at(-1)?.[1]?.items).toEqual([item2])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('bot chat-row click on-demand chatId lookup (Option a)', () => {
  it('uses the Needs-you cache with 0 extra RPCs when a matching item is cached', async () => {
    const bot = makeBot()
    const cachedItem = makeItem(21, {
      status: 'needs_you',
      chat: { id: 'chat-cached', kind: 'chat', title: 'Cached chat' }
    })
    rpc.handler = async () => ({ items: [cachedItem], counts: {}, seenEventId: 'e21' })

    const onItems = vi.fn()
    render(<ActivityInboxBotItemsReader bot={bot} onItems={onItems} />)
    await waitFor(() => expect(onItems.mock.calls.at(-1)?.[1]?.landed).toBe(true))
    rpc.calls = []

    const entry = makeBotChatEntry(bot, 'chat-cached')
    const view = render(
      <TooltipProvider>
        <div role="list">
          <ActivityInboxEntryRow
            entry={entry}
            selected={false}
            onOpened={() => {}}
            onOpenThread={(thread) => {
              actions.activeWorktreeId = thread.worktree.id
            }}
          />
        </div>
      </TooltipProvider>
    )
    fireEvent.click(view.getByRole('button'))
    expect(rpc.calls).toEqual([])
    expect(actions.openedItems).toEqual([{ botId: bot.id, uid: cachedItem.uid }])
  })

  it('performs one on-demand chatId-scoped list read when not in the Needs-you cache and opens the item', async () => {
    const bot = makeBot()
    const workingItem = makeItem(31, {
      status: 'working',
      chat: { id: 'chat-working', kind: 'chat', title: 'Working chat' }
    })
    rpc.handler = async (_bot, _method, params) => {
      if (params.chatId === 'chat-working') {
        return { items: [workingItem], counts: { working: 1 }, seenEventId: 'e31' }
      }
      return { items: [], counts: {}, seenEventId: 'e31' }
    }

    const entry = makeBotChatEntry(bot, 'chat-working')
    const view = render(
      <TooltipProvider>
        <div role="list">
          <ActivityInboxEntryRow
            entry={entry}
            selected={false}
            onOpened={() => {}}
            onOpenThread={(thread) => {
              actions.activeWorktreeId = thread.worktree.id
            }}
          />
        </div>
      </TooltipProvider>
    )
    fireEvent.click(view.getByRole('button'))

    await waitFor(() => {
      expect(actions.openedItems).toEqual([{ botId: bot.id, uid: workingItem.uid }])
    })
    expect(rpc.calls).toEqual([
      {
        botId: bot.id,
        method: 'bots.items.owner.list',
        params: { botId: bot.id, chatId: 'chat-working', summary: true }
      }
    ])
  })

  it('supersedes an earlier in-flight chatId lookup without incrementing botThreadOpenRevision', async () => {
    const bot = makeBot()
    const itemA = makeItem(41, {
      status: 'working',
      chat: { id: 'chat-a', kind: 'chat', title: 'Chat A' }
    })
    const itemB = makeItem(42, {
      status: 'working',
      chat: { id: 'chat-b', kind: 'chat', title: 'Chat B' }
    })
    let resolveA!: (value: BotItemsListRead) => void
    let resolveB!: (value: BotItemsListRead) => void
    rpc.handler = (_bot, _method, params) =>
      new Promise<BotItemsListRead>((resolve) => {
        if (params.chatId === 'chat-a') {
          resolveA = resolve
        } else {
          resolveB = resolve
        }
      })

    const view = render(
      <TooltipProvider>
        <div role="list">
          <ActivityInboxEntryRow
            entry={makeBotChatEntry(bot, 'chat-a')}
            selected={false}
            onOpened={() => {}}
            onOpenThread={(thread) => {
              actions.activeWorktreeId = thread.worktree.id
            }}
          />
          <ActivityInboxEntryRow
            entry={makeBotChatEntry(bot, 'chat-b')}
            selected={false}
            onOpened={() => {}}
            onOpenThread={(thread) => {
              actions.activeWorktreeId = thread.worktree.id
            }}
          />
        </div>
      </TooltipProvider>
    )
    const revisionBefore = botThreadOpenRevision()
    const buttons = view.getAllByRole('button')
    fireEvent.click(buttons[0]!)
    fireEvent.click(buttons[1]!)
    expect(botThreadOpenRevision()).toBe(revisionBefore)

    // Even if A resolves after B, A's stale reply must be discarded and only B opens.
    await act(async () => {
      resolveB({ items: [itemB], counts: {}, seenEventId: 'e42' })
      resolveA({ items: [itemA], counts: {}, seenEventId: 'e41' })
      await Promise.resolve()
    })

    expect(actions.openedItems).toEqual([{ botId: bot.id, uid: itemB.uid }])
    expect(botThreadOpenRevision()).toBe(revisionBefore)
  })

  it('falls back cleanly to the bot Home panel when the chat has no item or the RPC fails', async () => {
    const bot = makeBot()
    rpc.handler = () => Promise.reject(new Error('host unreachable'))

    const view = render(
      <TooltipProvider>
        <div role="list">
          <ActivityInboxEntryRow
            entry={makeBotChatEntry(bot, 'chat-none')}
            selected={false}
            onOpened={() => {}}
            onOpenThread={(thread) => {
              actions.activeWorktreeId = thread.worktree.id
            }}
          />
        </div>
      </TooltipProvider>
    )
    fireEvent.click(view.getByRole('button'))

    await act(async () => {
      await Promise.resolve()
    })
    expect(actions.rightSidebarTab).toBe('bot-activity')
    expect(actions.rightSidebarOpen).toBe(true)
    expect(actions.openedItems).toEqual([])
  })
})
