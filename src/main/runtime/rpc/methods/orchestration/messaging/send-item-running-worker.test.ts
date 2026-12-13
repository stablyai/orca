import { afterEach, expect, it, vi } from 'vitest'
import SyncDatabase from '../../../../../sqlite/sync-database'
import type { BotItemBotActor } from '../../../../../bots/bot-items-input'
import { migrateBotItems } from '../../../../../bots/bot-items-schema'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { resolveLocalDispatchSendTarget } from './send-dispatch-target'
import { noteSendOnItem, resolveItemOfRunningWorker } from './send-item-running-worker'

const BOT: BotItemBotActor = {
  kind: 'bot',
  botId: 'agent',
  chatId: 'home-chat'
}
const stores: BotItemsStore[] = []
afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

function setup() {
  const sync = new SyncDatabase(':memory:')
  migrateBotItems(sync)
  const store = new BotItemsStore(sync, false)
  stores.push(store)
  const add = (title: string, links: { kind: 'dispatch'; ref: string }[]) =>
    store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title,
        status: 'working',
        links
      },
      BOT,
      1_800_000_000_000
    )
  const changed = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the item lookup only calls botItems.store on this stub.
  const runtime = {
    botItems: {
      store: () => ({
        byNumber: async (n: number) => store.byNumber(n),
        get: async (uid: string) => store.get(uid),
        itemsLinking: async (...a: Parameters<BotItemsStore['itemsLinking']>) =>
          store.itemsLinking(...a),
        orcaComment: async (...a: Parameters<BotItemsStore['orcaComment']>) =>
          store.orcaComment(...a)
      }),
      changed
    }
  } as unknown as OrcaRuntimeService
  // ctx_follow follows up ctx_first, which was started for item `startedFor`.
  const contexts: Record<
    string,
    { follow_up_of_dispatch_id: string | null; origin_ref: string | null }
  > = {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lineage walk only calls getDispatchContextById on this stub.
  const db = {
    getDispatchContextById: (id: string) => contexts[id]
  } as unknown as OrchestrationDb
  return { store, add, runtime, db, contexts, changed }
}

it('accepts an item a working worker is linked to, through its follow-up chain', async () => {
  const { add, runtime, db, contexts, store } = setup()
  const item = add('Compare tools', [{ kind: 'dispatch', ref: 'ctx_first' }])
  contexts.ctx_first = { follow_up_of_dispatch_id: null, origin_ref: null }
  contexts.ctx_follow = {
    follow_up_of_dispatch_id: 'ctx_first',
    origin_ref: null
  }
  const found = await resolveItemOfRunningWorker(
    runtime,
    db,
    'ctx_follow',
    String(store.get(item.uid)!.number)
  )
  expect(found.uid).toBe(item.uid)
})

it('accepts the item a worker was started for', async () => {
  const { add, runtime, db, contexts, store } = setup()
  const item = add('Compare tools', [])
  contexts.ctx_w = {
    follow_up_of_dispatch_id: null,
    origin_ref: `bot-item:${item.uid}`
  }
  const found = await resolveItemOfRunningWorker(
    runtime,
    db,
    'ctx_w',
    String(store.get(item.uid)!.number)
  )
  expect(found.uid).toBe(item.uid)
})

it('refuses an item the worker is not linked to', async () => {
  const { add, runtime, db, contexts, store } = setup()
  add('Other', [{ kind: 'dispatch', ref: 'ctx_other' }])
  const item = add('Compare tools', [])
  contexts.ctx_w = { follow_up_of_dispatch_id: null, origin_ref: null }
  await expect(
    resolveItemOfRunningWorker(runtime, db, 'ctx_w', String(store.get(item.uid)!.number))
  ).rejects.toThrow(/not linked to item .*Nothing was sent/)
})

it('records the sent mail on the item without mailing a chat', async () => {
  const { add, runtime, store, changed } = setup()
  const item = add('Compare tools', [])
  store.markMailSent(store.owedMail(0).mails.flatMap((m) => m.changes.map(({ event }) => event.id)))
  await noteSendOnItem(runtime, store.get(item.uid)!, 'ctx_w', {
    type: 'question',
    subject: 'One more',
    body: 'Also add a test.'
  })
  const line = store.events(item.uid, 0, 50).find((e) => e.actor.kind === 'orca')
  expect(line?.data.text).toBe(
    'Sent to worker dispatch:ctx_w (question): One more\n\nAlso add a test.'
  )
  expect(store.owedMail(0).mails).toEqual([])
  expect(changed).toHaveBeenCalledOnce()
})

it('accepts the item when the worker is linked to three or more items', async () => {
  const { add, runtime, db, contexts, store } = setup()
  add('One', [{ kind: 'dispatch', ref: 'ctx_w' }])
  add('Two', [{ kind: 'dispatch', ref: 'ctx_w' }])
  const third = add('Three', [{ kind: 'dispatch', ref: 'ctx_w' }])
  contexts.ctx_w = { follow_up_of_dispatch_id: null, origin_ref: null }
  const found = await resolveItemOfRunningWorker(
    runtime,
    db,
    'ctx_w',
    String(store.get(third.uid)!.number)
  )
  expect(found.uid).toBe(third.uid)
})

it('delivers to the successor when the worker is steered during the item lookup', async () => {
  const { add, runtime, db, contexts, store } = setup()
  const item = add('Compare tools', [{ kind: 'dispatch', ref: 'ctx_settled' }])
  contexts.ctx_settled = { follow_up_of_dispatch_id: null, origin_ref: null }
  contexts.ctx_next = { follow_up_of_dispatch_id: 'ctx_settled', origin_ref: null }
  let settled = false
  const items = runtime.botItems.store()
  runtime.botItems.store = () => ({
    ...items,
    byNumber: async (n: number) => {
      const found = await items.byNumber(n)
      // The worker settles while the item lookup is in flight.
      settled = true
      return found
    }
  })
  const resolved = await resolveLocalDispatchSendTarget({
    ctx: { runtime },
    runtime,
    db,
    addressedDispatchId: 'ctx_settled',
    from: 'coordinator',
    params: { subject: 'One more' },
    forItem: String(store.get(item.uid)!.number),
    planFollowUp: (id) =>
      id === 'ctx_settled' && settled ? { kind: 'steer', dispatchId: 'ctx_next' } : undefined
  })
  expect(resolved).toMatchObject({
    kind: 'deliver',
    dispatchId: 'ctx_next',
    item: { uid: item.uid }
  })
})

it('finds a link on the first step of a follow-up chain longer than 100', async () => {
  const { add, runtime, db, contexts, store } = setup()
  const item = add('Compare tools', [{ kind: 'dispatch', ref: 'ctx_0' }])
  contexts.ctx_0 = { follow_up_of_dispatch_id: null, origin_ref: null }
  for (let i = 1; i <= 150; i++) {
    contexts[`ctx_${i}`] = { follow_up_of_dispatch_id: `ctx_${i - 1}`, origin_ref: null }
  }
  const found = await resolveItemOfRunningWorker(
    runtime,
    db,
    'ctx_150',
    String(store.get(item.uid)!.number)
  )
  expect(found.uid).toBe(item.uid)
})
