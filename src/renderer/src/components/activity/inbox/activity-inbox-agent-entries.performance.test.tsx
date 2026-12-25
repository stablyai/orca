// @vitest-environment happy-dom
// Guards O(N) single-lookup scaling in `agentEntriesOf` (at most 1 `botOfWorkspace` /
// `getKnownWorktreeById` lookup per thread) and O(1) RPC-per-counted-bot scaling in
// `use-bot-needs-you-items` regardless of total open/closed item count.
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import type { BotItemsListRead } from '../../../../../shared/bots/bot-item-schema'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { THREADS } from '../sidebar/activity-inbox-v1-data-fixture'
import type * as BotWorkspaceModule from './activity-inbox-bot-workspace'

const counters = vi.hoisted(
  (): {
    botOfWorkspaceCalls: number
    getKnownWorktreeByIdCalls: number
    rpcCalls: { botId: string; method: string; params: Record<string, unknown> }[]
  } => ({
    botOfWorkspaceCalls: 0,
    getKnownWorktreeByIdCalls: 0,
    rpcCalls: []
  })
)

const rpcState = vi.hoisted(() => ({
  itemsByBot: new Map<string, BotItem[]>()
}))

vi.mock('./activity-inbox-bot-workspace', async (importOriginal) => {
  const actual = await importOriginal<typeof BotWorkspaceModule>()
  return {
    ...actual,
    botOfWorkspace: (...args: Parameters<typeof actual.botOfWorkspace>) => {
      counters.botOfWorkspaceCalls += 1
      return actual.botOfWorkspace(...args)
    }
  }
})

vi.mock('@/store', () => {
  const state = {
    getKnownWorktreeById: (id: string) => {
      counters.getKnownWorktreeByIdCalls += 1
      return { id, hostId: 'local' }
    },
    folderWorkspaces: [],
    worktreesByRepo: {},
    detectedWorktreesByRepo: {},
    unifiedTabsByWorktree: {},
    agentStatusByPaneKey: new Map(),
    workspaceLineageByWorktreeId: {}
  }
  return {
    useAppStore: Object.assign((selector: (s: typeof state) => unknown) => selector(state), {
      getState: () => state,
      subscribe: () => () => {}
    })
  }
})

vi.mock('@/lib/bot-hosts', () => ({
  botRefKey: (ref: { hostId: string; id: string }) => `${ref.hostId}\u0000${ref.id}`,
  botTarget: (ref: { hostId: string }) => ({ kind: 'host', hostId: ref.hostId }),
  callBotRpc: (
    bot: { hostId: string; id: string },
    method: string,
    params: Record<string, unknown>
  ): Promise<BotItemsListRead> => {
    counters.rpcCalls.push({ botId: bot.id, method, params })
    const all = rpcState.itemsByBot.get(bot.id) ?? []
    const items = params.needsYouOnly ? all.filter((item) => item.status === 'needs_you') : all
    return Promise.resolve({ items, counts: {}, seenEventId: 'e5' })
  }
}))

vi.mock('@/components/bots/items/use-bot-items-seen-mark', () => ({
  useBotItemsSeenMark: () => 'e1'
}))

vi.mock('@/lib/bot-catalog-snapshot', () => ({
  readBots: () => [],
  readBotNeedsYouOthersLast: () => 5,
  subscribeToBotChanges: () => () => {}
}))

const { agentEntriesOf } = await import('./activity-inbox-agent-entries')
const { ActivityInboxBotItemsReader } = await import('./ActivityInboxBotRows')

function makeBots(count: number): Bot[] {
  return Array.from({ length: count }, (_, index) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests read only these Bot fields.
    return {
      id: `perf-bot-${index}`,
      hostId: 'local',
      name: `Perf Bot ${index}`,
      folderWorkspaceId: `fw-perf-${index}`,
      chatSessionId: `chat-perf-${index}`,
      itemsStale: null,
      handedPairedWorkspaces: []
    } as unknown as Bot
  })
}

function makeThreads(count: number, bots: readonly Bot[]): AgentPaneThread[] {
  const base = THREADS[2]
  return Array.from({ length: count }, (_, index) => {
    // 10% bot home finished turns (hidden), 90% regular user finished turns (visible).
    const bot = index % 10 === 0 ? bots[index % bots.length] : null
    const worktreeId = bot ? folderWorkspaceKey(bot.folderWorkspaceId) : `wt-user-${index}`
    return {
      ...base,
      paneKey: `perf-pane-${index}`,
      latestTimestamp: 1_800_000_000_000 + index,
      worktree: { ...base.worktree, id: worktreeId, hostId: 'local' }
    }
  })
}

function seedBotItems(botId: string, totalItems: number, needsYouCount = 5): void {
  const items: BotItem[] = Array.from({ length: totalItems }, (_, index) =>
    makeTestBotItem(index + 1, {
      uid: `${botId}-item-${index + 1}`,
      status: index < needsYouCount ? 'needs_you' : index % 2 === 0 ? 'working' : 'done',
      snoozedUntil: null,
      lastActivityAt: 1_800_000_000_000 + index,
      othersLastEventId: `e${index + 1}`,
      lastEventId: `e${index + 1}`
    })
  )
  rpcState.itemsByBot.set(botId, items)
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  counters.botOfWorkspaceCalls = 0
  counters.getKnownWorktreeByIdCalls = 0
  counters.rpcCalls = []
  rpcState.itemsByBot.clear()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ActivityInbox renderer hot-path scale contracts', () => {
  it('calls botOfWorkspace at most once per thread and avoids redundant getKnownWorktreeById lookups at N=100 and 10N=1,000', () => {
    const bots = makeBots(4)
    const measure = (n: number) => {
      counters.botOfWorkspaceCalls = 0
      counters.getKnownWorktreeByIdCalls = 0
      const threads = makeThreads(n, bots)
      const result = agentEntriesOf(threads, bots, new WeakMap())
      return {
        entries: result.entries.length,
        botOfWorkspaceCalls: counters.botOfWorkspaceCalls,
        getKnownWorktreeByIdCalls: counters.getKnownWorktreeByIdCalls
      }
    }

    const at100 = measure(100)
    const at1000 = measure(1_000)

    // 90% user finished turns listed; 10% bot finished turns hidden.
    expect(at100.entries).toBe(90)
    expect(at1000.entries).toBe(900)

    // Strictly 1 botOfWorkspace lookup per thread (would be 190 / 1,900 before deduplication).
    expect(at100.botOfWorkspaceCalls).toBe(100)
    expect(at1000.botOfWorkspaceCalls).toBe(1_000)

    // Zero redundant getKnownWorktreeById lookups on normal user and known bot workspaces.
    expect(at100.getKnownWorktreeByIdCalls).toBe(0)
    expect(at1000.getKnownWorktreeByIdCalls).toBe(0)
  })

  it('issues exactly 1 needsYouOnly RPC per counted bot at N=100 and 10N=1,000 items (shared with pruner)', async () => {
    const measureBotReads = async (botSuffix: string, totalItems: number) => {
      counters.rpcCalls = []
      const [bot] = makeBots(1).map((b) => ({ ...b, id: `scale-${botSuffix}` }))
      seedBotItems(bot.id, totalItems, 5)
      const inboxReports = vi.fn()
      const prunerReports = vi.fn()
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
      const listed = inboxReports.mock.calls.at(-1)?.[1]?.items?.length ?? 0
      const calls = [...counters.rpcCalls]
      view.unmount()
      return { listed, calls }
    }

    const at100 = await measureBotReads('100', 100)
    const at1000 = await measureBotReads('1000', 1_000)

    expect(at100.listed).toBe(5)
    expect(at1000.listed).toBe(5)
    expect(at100.calls).toHaveLength(1)
    expect(at1000.calls).toHaveLength(1)
    expect(at100.calls[0]?.params).toEqual({
      botId: 'scale-100',
      summary: true,
      needsYouOnly: true
    })
    expect(at1000.calls[0]?.params).toEqual({
      botId: 'scale-1000',
      summary: true,
      needsYouOnly: true
    })
  })
})
