import { describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import type * as SessionTabs from '../../../../../bots/bot-session-tabs'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { oneTransferAtATime } from './worker-transfer'
import { assertNoLinkedWorkerStays, moveWithItems, planWithItems } from './worker-transfer-items'

vi.mock('../../../../../bots/bot-session-tabs', async (actual) => ({
  ...(await actual<typeof SessionTabs>()),
  botOfSession: () => ({ id: 'bot' })
}))

const SOURCE = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0b01')
const DESTINATION = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0b02')
const BOT = { id: 'bot', name: 'Bot' }

describe('moving a worker with its Items', () => {
  it('puts each Item back with its chat and source when the worker move fails', async () => {
    const store = BotItemsStore.open(':memory:')
    const { uid } = store.add(
      {
        ownerBotId: BOT.id,
        chatId: 'side-chat',
        source: { kind: 'thread', title: 'Release thread' },
        title: 'Ship it',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: BOT.id, chatId: 'side-chat' }
    )
    const runtime = {
      botItems: {
        chatRootOf: (id: string) => id,
        chatSource: () => ({ kind: 'home', title: 'Home Chat' }),
        changed: () => {}
      }
    }
    let ownerDuringMove: string | undefined

    await expect(
      moveWithItems(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these runtime fields are read.
        runtime as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only id and name are read.
        BOT as never,
        DESTINATION,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the local store answers these calls synchronously.
        { store: store as never, items: [store.get(uid)!], dispatchIds: [] },
        () => {
          ownerDuringMove = store.get(uid)!.chatId
          throw new Error('worker move refused')
        }
      )
    ).rejects.toThrow('worker move refused')

    expect(ownerDuringMove).toBe(DESTINATION)
    expect(store.get(uid)).toMatchObject({
      chatId: 'side-chat',
      source: { kind: 'thread', title: 'Release thread' }
    })
    store.dispose()
  })

  it('restores the other Items when one cannot be put back', async () => {
    const store = BotItemsStore.open(':memory:')
    const actor = { kind: 'bot', botId: BOT.id, chatId: 'side-chat' } as const
    const items = ['first', 'second'].map((title) => {
      const source = { kind: 'chat', title: null } as const
      const added = store.add(
        { ownerBotId: BOT.id, chatId: 'side-chat', source, title, status: 'working', links: [] },
        actor
      )
      return store.get(added.uid)!
    })
    const flaky = {
      reassign: (...args: Parameters<BotItemsStore['reassign']>) => {
        if (args[0] === items[0].uid && args[1].kind === 'bot' && args[1].chatId === 'side-chat') {
          throw new Error('disk full')
        }
        return store.reassign(...args)
      }
    }
    const runtime = {
      botItems: {
        chatRootOf: (id: string) => id,
        chatSource: () => ({ kind: 'home', title: 'Home Chat' }),
        changed: () => {}
      }
    }

    await expect(
      moveWithItems(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these runtime fields are read.
        runtime as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only id and name are read.
        BOT as never,
        DESTINATION,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only reassign is called.
        { store: flaky as never, items, dispatchIds: [] },
        () => {
          throw new Error('worker move refused')
        }
      )
    ).rejects.toThrow(/could not be put back.*worker move refused/)

    expect(store.get(items[1].uid)!.chatId).toBe('side-chat')
    store.dispose()
  })

  it('finds Items of pulled-in workers, and refuses to leave a tracked worker behind', async () => {
    const db = new OrchestrationDb(':memory:')
    const store = BotItemsStore.open(':memory:')
    const runOf = () =>
      db.createRun({
        objective: 'work',
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: SOURCE
      })
    const workerIn = (runId: string, handle: string, creator?: string) =>
      db.createDispatchContext({
        taskId: db.createTask({ runId, spec: handle }).id,
        assigneeHandle: handle,
        creator: creator ? { kind: 'terminal', handle: creator } : { kind: 'system' },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
    const run = runOf()
    const first = workerIn(run.id, 'term_first')
    const second = workerIn(run.id, 'term_second')
    const helper = workerIn(run.id, 'term_helper', 'term_second')
    const elsewhere = workerIn(runOf().id, 'term_elsewhere')
    const track = (title: string, ids: string[]) =>
      store.add(
        {
          ownerBotId: BOT.id,
          chatId: 'side-chat',
          source: { kind: 'chat', title: null },
          title,
          status: 'working',
          links: ids.map((ref) => ({ kind: 'dispatch' as const, ref }))
        },
        { kind: 'bot', botId: BOT.id, chatId: 'side-chat' }
      )
    track('both', [first.id, second.id, elsewhere.id])
    track('helper only', [helper.id])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these runtime fields are read.
    const runtime = {
      getOrchestrationDb: () => db,
      botItems: { existingStore: async () => store },
      bots: {}
    } as never

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only id is read.
    const { plan, linked } = await planWithItems(runtime, BOT as never, first.id)

    expect(linked.items.map((item) => item.title).toSorted()).toEqual(['both', 'helper only'])
    expect(() =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only id is read.
      assertNoLinkedWorkerStays(runtime, BOT as never, plan, linked.dispatchIds, DESTINATION)
    ).toThrow(new RegExp(`${elsewhere.id}.*Nothing changed`))
    store.dispose()
    db.close()
  })

  it('runs one transfer at a time', async () => {
    const runtime = {}
    const order: string[] = []
    const transfer = (name: string) => async () => {
      order.push(`${name} starts`)
      await Promise.resolve()
      order.push(`${name} ends`)
    }

    await Promise.all(
      ['a', 'b'].map((name) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime is only a key.
        oneTransferAtATime(runtime as never, transfer(name))
      )
    )

    expect(order).toEqual(['a starts', 'a ends', 'b starts', 'b ends'])
  })
})
