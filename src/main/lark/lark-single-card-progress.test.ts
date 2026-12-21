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
      getOrchestrationDb: () => ({ db }),
      botItems: { existingStore: async () => ({ get, events: async () => [] }) }
    } as never
    expect(await readSingleCardProgress(runtime, 'worker', 'turn')).toEqual([
      'Item 12 · In progress'
    ])
    expect(await readSingleCardProgress(runtime, 'worker', 'other-turn')).toEqual([])
    expect(await readSingleCardProgress(runtime, 'other-topic', 'turn')).toEqual([
      'Handed off, status unknown'
    ])
    current.status = 'needs_you'
    expect(await readSingleCardProgress(runtime, 'worker', 'turn')).toEqual([
      'Item 12 · Needs input'
    ])
    current.status = 'done'
    expect(await readSingleCardProgress(runtime, 'worker', 'turn')).toEqual(['Item 12 · Completed'])
    current.ownerBotId = 'other'
    expect(await readSingleCardProgress(runtime, 'worker', 'turn')).toEqual([
      'Handed off, status unknown'
    ])
  } finally {
    db.close()
    vi.unstubAllEnvs()
  }
})

it('ignores stale item revisions and detaches after completion', async () => {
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
    item = { ...item, status: 'done', version: 5 }
    emit({ type: 'botsChanged', kinds: ['items'], botIds: ['next'], itemUids: { other: ['2'] } })
    expect(await readSingleCardProgress(runtime, 'worker', 'turn')).toEqual(['Item 12 · Completed'])
    await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1))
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
