import { describe, expect, it, vi } from 'vitest'
import { BotDispatchOwnerIndex } from './bot-dispatch-owner-index'
import { createBotChatTreeIndex } from './bot-chat-tree-index'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { Bot } from '../../shared/bot-types'
import type { AgentSessionRecordReader } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

function makeBot(id: string): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub carries only fields read by BotChatTreeIndex.
  return {
    id,
    name: `Bot ${id}`,
    folderWorkspaceId: `ws_${id}`,
    chatSessionId: null,
    paused: false
  } as unknown as Bot
}

describe('BotDispatchOwnerIndex', () => {
  it('syncs, updates, prunes, and clears dispatch ownership accurately', () => {
    const index = new BotDispatchOwnerIndex()
    index.sync(
      'bot_a',
      new Map([
        ['ctx_1', {}],
        ['ctx_2', {}]
      ])
    )
    index.sync(
      'bot_b',
      new Map([
        ['ctx_2', {}],
        ['ctx_3', {}]
      ])
    )

    expect(index.owners('ctx_1')).toEqual(['bot_a'])
    expect(index.owners('ctx_2')?.sort()).toEqual(['bot_a', 'bot_b'])
    expect(index.owners('ctx_3')).toEqual(['bot_b'])
    expect(index.owners('ctx_missing')).toBeNull()

    // Removing ctx_1 from bot_a removes its reverse entry without touching ctx_2.
    index.sync('bot_a', new Map([['ctx_2', {}]]))
    expect(index.owners('ctx_1')).toBeNull()
    expect(index.owners('ctx_2')?.sort()).toEqual(['bot_a', 'bot_b'])

    // Deleting bot_b leaves bot_a on ctx_2 and clears ctx_3.
    index.deleteBot('bot_b')
    expect(index.owners('ctx_2')).toEqual(['bot_a'])
    expect(index.owners('ctx_3')).toBeNull()

    index.clear()
    expect(index.owners('ctx_2')).toBeNull()
  })

  it('keeps indexedOwnersOf lookup constant as bot count scales from 10 to 1000', () => {
    for (const botCount of [10, 1000]) {
      const db = new OrchestrationDb(':memory:')
      const bots = Array.from({ length: botCount }, (_, i) => makeBot(`bot_${i}`))
      const botsSpy = vi.fn(() => bots)
      const inputsSpy = vi.fn((bot: Bot) => ({
        botId: bot.id,
        homeSessionId: `11111111-1111-4111-8111-${String(bot.id).replace(/\D/g, '').padStart(12, '0')}`,
        folderWorkspaceId: bot.folderWorkspaceId,
        worktreeIds: [],
        sessionIds: []
      }))
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the reader methods used by base().
      const reader = {
        getRecord: () => undefined,
        listRecords: () => [],
        listByWorkspace: () => [],
        recordCount: () => 0,
        commitSequence: () => 0
      } as unknown as AgentSessionRecordReader

      const treeIndex = createBotChatTreeIndex({
        bots: botsSpy,
        records: () => reader,
        db: () => db,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: empty background run stub for base().
        backgroundRuns: { listForBot: () => [], runsOf: () => [] } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test inputs stub returns minimal BotChatInputs.
        inputs: inputsSpy as never,
        changed: () => {}
      })

      // Seed one warm dispatch owner directly on the index's placement map via a single bot read.
      const warmBot = bots[0]!
      const built = treeIndex.base(warmBot)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: placement map value is opaque to BotDispatchOwnerIndex.
      built.placement.set('ctx_hot', { kind: 'chat', sessionId: 'sess_1' } as never)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: syncs the warm placement into the private index without reading 1000 bots.
      ;(treeIndex as unknown as { dispatchOwners: BotDispatchOwnerIndex }).dispatchOwners.sync(
        warmBot.id,
        built.placement
      )

      botsSpy.mockClear()
      inputsSpy.mockClear()

      // 50 repeated progress lookups for the warm dispatch must do zero bot-list scans and zero cold reads.
      for (let i = 0; i < 50; i += 1) {
        expect(treeIndex.indexedOwnersOf('ctx_hot')).toEqual([warmBot.id])
      }
      expect(botsSpy).not.toHaveBeenCalled()
      expect(inputsSpy).not.toHaveBeenCalled()

      treeIndex.dispose()
      db.close()
    }
  })
})
