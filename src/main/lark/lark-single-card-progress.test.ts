import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { readSingleCardProgress } from './lark-single-card-progress'

it('isolates handoffs by group, thread, root and current item owner', async () => {
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_BOT_ID', 'owner')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_APP_ID', 'cli_test')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_CHAT_ID', 'oc_group')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_ENABLED', '1')
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(
      'CREATE TABLE bot_requests(from_bot_id TEXT,to_bot_id TEXT,purpose TEXT,record TEXT,root_key TEXT )'
    )
    const insert = db.prepare(
      "INSERT INTO bot_requests(from_bot_id,to_bot_id,purpose,record,root_key) VALUES('owner','worker','handoff',?,'turn')"
    )
    for (const [externalId, placeId, item] of [
      ['worker', 'oc_group', '1'],
      ['worker', 'other', '2'],
      ['other-topic', 'oc_group', undefined],
      ['worker', 'oc_group', '1']
    ]) {
      insert.run(
        JSON.stringify({
          conversation: { source: 'lark', externalId },
          originPlace: { source: 'lark', placeId },
          item,
          body: 'Earlier estimate'
        })
      )
    }
    const current = { uid: '1', ownerBotId: 'worker', number: 12, status: 'working', version: 3 }
    const get = vi.fn(async () => current)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: One-shot reads use only the orchestration database and item lookup.
    const runtime = {
      onClientEvent: () => vi.fn(),
      getOrchestrationDb: () => ({ db }),
      botItems: { existingStore: async () => ({ get, events: async () => [] }) }
    } as never
    expect(await readSingleCardProgress(runtime, 'worker', 'turn')).toEqual([
      'Item 12 · In progress'
    ])
    expect(await readSingleCardProgress(runtime, 'worker', 'other-turn')).toEqual([])
    expect(await readSingleCardProgress(runtime, 'other-topic', 'turn')).toEqual([''])
    const update = vi.fn()
    for (const topic of ['other-topic', 'worker']) {
      // 混合转交中已完成的事项不能代替未关联的请求宣告完成。
      if (topic === 'worker') {
        current.status = 'done'
        insert.run(
          JSON.stringify({
            conversation: { source: 'lark', externalId: topic },
            originPlace: { source: 'lark', placeId: 'oc_group' }
          })
        )
      }
      const controller = new AbortController()
      await readSingleCardProgress(runtime, topic, 'turn', { controller, update })
      expect(controller.signal.reason).toBe('unresolved')
      expect(update).not.toHaveBeenCalled()
    }
    db.exec("DELETE FROM bot_requests WHERE json_extract(record,'$.item') IS NULL")
    current.status = 'needs_you'
    expect(await readSingleCardProgress(runtime, 'worker', 'turn')).toEqual([
      'Item 12 · Needs input'
    ])
    current.status = 'done'
    expect(await readSingleCardProgress(runtime, 'worker', 'turn')).toEqual(['Item 12 · Completed'])
    current.ownerBotId = 'other'
    expect(await readSingleCardProgress(runtime, 'worker', 'turn')).toEqual([''])
  } finally {
    db.close()
    vi.unstubAllEnvs()
  }
})

it.each(['settled', 'failed'])('detaches when %s', async (reason) => {
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_BOT_ID', 'owner')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_APP_ID', 'cli_test')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_CHAT_ID', 'oc_group')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_ENABLED', '1')
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(
      'CREATE TABLE bot_requests(from_bot_id TEXT,to_bot_id TEXT,purpose TEXT,record TEXT,root_key TEXT)'
    )
    db.prepare("INSERT INTO bot_requests VALUES('owner','worker','handoff',?,'turn')").run(
      JSON.stringify({
        conversation: { source: 'lark', externalId: 'worker' },
        originPlace: { source: 'lark', placeId: 'oc_group' },
        item: '1'
      })
    )
    let item = { ownerBotId: 'worker', number: 12, status: 'working', uid: '1', version: 3 }
    const stop = vi.fn()
    const onClientEvent = vi.fn((_listener: (event: unknown) => void) => stop)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The watcher uses only the supplied database, item lookup and event subscription.
    const runtime = {
      getOrchestrationDb: () => ({ db }),
      botItems: {
        existingStore: async () => ({
          get: async () => item,
          events: async () => [
            {
              kind: 'reassigned',
              data: { from: { kind: 'bot', botId: 'worker' }, to: { kind: 'bot', botId: 'next' } }
            }
          ]
        })
      },
      onClientEvent
    } as never
    const update = vi.fn(async (_text: string, _done: boolean) => {})
    const controller = new AbortController()
    await readSingleCardProgress(runtime, 'worker', 'turn', { controller, update })
    const emit = onClientEvent.mock.calls[0][0]
    const event = { type: 'botsChanged', itemUids: { worker: ['1'] } }
    item = { ...item, status: 'planned', version: 2 }
    emit(event)
    await new Promise((resolve) => setImmediate(resolve))
    expect(update.mock.calls).toEqual([['Item 12 · In progress', false]])
    item = { ...item, ownerBotId: 'next', status: 'waiting', version: 4 }
    emit({ type: 'botsChanged', kinds: ['items'], botIds: ['worker'] })
    await vi.waitFor(() => expect(update).toHaveBeenCalledWith('Item 12 · Waiting', false))
    if (reason === 'failed') {
      update.mockRejectedValueOnce(new Error('offline'))
    }
    item = { ...item, status: 'done', version: 5 }
    emit({ type: 'botsChanged', kinds: ['items'], botIds: ['next'], itemUids: { other: ['2'] } })
    expect(await readSingleCardProgress(runtime, 'worker', 'turn')).toEqual(['Item 12 · Completed'])
    await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1))
    expect(controller.signal.reason).toBe(reason)
    expect(update.mock.calls).toEqual([
      ['Item 12 · In progress', false],
      ['Item 12 · Waiting', false],
      ['Item 12 · Completed', true]
    ])
  } finally {
    db.close()
    vi.unstubAllEnvs()
  }
})

it.each(['race', 'two rows'])('follows reassigned work through %s', async (mode) => {
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_BOT_ID', 'owner')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_CHAT_ID', 'group')
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(
      'CREATE TABLE bot_requests(from_bot_id TEXT,to_bot_id TEXT,purpose TEXT,record TEXT,root_key TEXT)'
    )
    for (const bot of mode === 'race' ? ['a'] : ['a', 'b']) {
      db.prepare("INSERT INTO bot_requests VALUES('owner',?,'handoff',?,'turn')").run(
        bot,
        JSON.stringify({
          conversation: { source: 'lark', externalId: 'topic' },
          originPlace: { source: 'lark', placeId: 'group' },
          item: '1'
        })
      )
    }
    let item = { uid: '1', ownerBotId: 'b', number: 1, version: 2, status: 'working' }
    const events = async () => {
      if (mode === 'race' && item.version === 2) {
        item = { ...item, ownerBotId: 'c', version: 3 }
      }
      return (
        mode === 'race'
          ? [
              ['a', 'b'],
              ['b', 'c']
            ]
          : [['a', 'b']]
      ).map(([from, to]) => ({
        kind: 'reassigned',
        data: { from: { kind: 'bot', botId: from }, to: { kind: 'bot', botId: to } }
      }))
    }
    const onClientEvent = vi.fn((_listener: (event: unknown) => void) => vi.fn())
    const update = vi.fn(async (_text: string, _done: boolean) => {})
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the handoff database, item store and event listener are used.
    const runtime = {
      getOrchestrationDb: () => ({ db }),
      botItems: { existingStore: async () => ({ get: async () => item, events }) },
      onClientEvent
    } as never
    const controller = new AbortController()
    await readSingleCardProgress(runtime, 'topic', 'turn', { controller, update })
    expect(controller.signal.aborted).toBe(false)
    item = { ...item, status: 'done', version: 4 }
    onClientEvent.mock.calls[0][0]({
      type: 'botsChanged',
      kinds: ['items'],
      botIds: [item.ownerBotId]
    })
    await vi.waitFor(() => expect(controller.signal.aborted).toBe(true))
    expect(update.mock.calls.at(-1)).toEqual([
      mode === 'race' ? 'Item 1 · Completed' : 'Item 1 · Completed, Item 1 · Completed',
      true
    ])
  } finally {
    db.close()
    vi.unstubAllEnvs()
  }
})
