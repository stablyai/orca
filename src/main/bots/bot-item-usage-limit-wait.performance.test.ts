// Fleet-scale stall fix (#51982): BotItemUsageLimitWaits previously scanned every tracked session summary on
// each status event, loaded every historical dispatch-linked item, and issued per-item usageLimitWait
// worker RPCs even for no-op items. Guards O(1) status updates and zero no-op store writes.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionStatusSummary } from '../../shared/agent-session/agent-session-wire'
import type { BotItemLinkView } from '../../shared/bots/bot-items'
import { BotItemUsageLimitWaits } from './bot-item-usage-limit-wait'
import type { BotItemUsageLimitStore } from './bot-item-usage-limit-moves'
import type { BotItemBotActor } from './bot-items-input'
import type { WorkerRead } from './bot-items-link-join'
import type { BotItemLinkRecord } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot', chatId: 'home' }
const HOUR = 3_600_000
const NOW = Date.UTC(2026, 10, 22, 12)

function summary(
  sessionId: string,
  cut?: { resetsAt: number; continueAt?: number; state: 'scheduled' | 'off' | 'cancelled' },
  updatedAt = NOW
): AgentSessionStatusSummary {
  return {
    sessionId,
    workspaceId: 'shared-worktree',
    agent: 'claude',
    status: null,
    latestPrompt: '',
    updatedAt,
    ...(cut ? { usageLimitContinue: { turnItemId: 't', ...cut } } : {})
  }
}

describe('BotItemUsageLimitWaits performance contract', () => {
  const stores: BotItemsStore[] = []
  afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

  it('handles unrelated status events in O(1) and avoids loading closed items or sending no-op wait writes', async () => {
    const store = BotItemsStore.open(':memory:')
    stores.push(store)

    // Seed 80 closed dispatch-linked items that should never be loaded during usage-limit checks.
    for (let i = 0; i < 80; i += 1) {
      const { uid } = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: BOT.chatId,
          source: { kind: 'home', title: null },
          title: `Closed ${i}`,
          status: 'working',
          links: [{ kind: 'dispatch', ref: `done_ctx_${i}` }]
        },
        BOT
      )
      store.close(uid, 'done', undefined, BOT)
    }

    // Seed 5 working items: 1 with a stopped worker, 4 with healthy workers.
    const workingUids: string[] = []
    for (let i = 0; i < 5; i += 1) {
      const { uid } = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: BOT.chatId,
          source: { kind: 'home', title: null },
          title: `Working ${i}`,
          status: 'working',
          links: [{ kind: 'dispatch', ref: `live_ctx_${i}` }]
        },
        BOT
      )
      workingUids.push(uid)
    }

    const viewRowsSizes: number[] = []
    let usageLimitWaitCalls = 0
    const remote: BotItemUsageLimitStore = {
      workingDispatchItemUids: async () => store.workingDispatchItemUids(),
      usageLimitWaitUids: async () => store.usageLimitWaitUids(),
      viewRows: async (uids) => {
        viewRowsSizes.push(uids.length)
        return store.viewRows(uids)
      },
      usageLimitWait: async (uid, text) => {
        usageLimitWaitCalls += 1
        return store.usageLimitWait(uid, text)
      }
    }

    const rootCalls = vi.fn((sessionId: string) => sessionId)
    const waits = new BotItemUsageLimitWaits({
      store: () => remote,
      join: {
        readLinkedWorkers: async () => new Map<string, WorkerRead>(),
        linkView: (link: BotItemLinkRecord): BotItemLinkView => ({
          kind: 'dispatch',
          ref: link.ref,
          latest: null,
          title: null,
          state: 'working',
          host: null,
          startedAt: null,
          settledAt: null,
          report: null,
          pr: null
        })
      },
      sessionOf: (dispatchId) => `sess_${dispatchId}`,
      root: rootCalls,
      changed: () => {}
    })

    // Seed 100 active sessions in the snapshot; session for live_ctx_0 is stopped.
    const sessions = [
      summary('sess_live_ctx_0', { resetsAt: NOW + HOUR, state: 'off' }),
      ...Array.from({ length: 99 }, (_, i) => summary(`sess_live_ctx_${i + 1}`))
    ]
    waits.saw({ type: 'snapshot', sessions }, NOW)
    await waits.settled()

    // Only the 5 working items were loaded (not the 80 closed ones), and only the 1 stopped item wrote.
    expect(viewRowsSizes).toEqual([5])
    expect(usageLimitWaitCalls).toBe(1)
    expect(store.get(workingUids[0]!)?.status).toBe('waiting')
    expect(store.get(workingUids[1]!)?.status).toBe('working')

    // 10 unrelated status events must resolve only the single touched session (O(1)), not all 100.
    rootCalls.mockClear()
    usageLimitWaitCalls = 0
    for (let i = 1; i <= 10; i += 1) {
      waits.saw(
        { type: 'status', session: summary(`sess_live_ctx_${i}`, undefined, NOW + i) },
        NOW + i
      )
    }
    await waits.settled()
    expect(rootCalls).toHaveBeenCalledTimes(10)
    expect(usageLimitWaitCalls).toBe(0)

    // Repeated recheck() while nothing changed must send zero no-op usageLimitWait writes.
    waits.recheck()
    await waits.settled()
    expect(usageLimitWaitCalls).toBe(0)

    // Control: clearing the stop moves the waiting item back to working in 1 write.
    waits.saw(
      { type: 'status', session: summary('sess_live_ctx_0', undefined, NOW + 20) },
      NOW + 20
    )
    await waits.settled()
    expect(usageLimitWaitCalls).toBe(1)
    expect(store.get(workingUids[0]!)?.status).toBe('working')
  })
})
