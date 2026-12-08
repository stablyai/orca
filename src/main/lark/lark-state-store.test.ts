import { afterEach, describe, expect, it } from 'vitest'
import { LARK_SEEN_MESSAGE_TTL_MS, LarkStateStore } from './lark-state-store'

describe('LarkStateStore', () => {
  const stores: LarkStateStore[] = []

  afterEach(() => {
    for (const store of stores.splice(0)) {
      store.close()
    }
  })

  function makeStore(): LarkStateStore {
    const store = new LarkStateStore(':memory:')
    stores.push(store)
    return store
  }

  it('deduplicates message_id per appId within the 7-day TTL and accepts after expiry', () => {
    const store = makeStore()
    const t0 = 1_700_000_000_000

    expect(store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_1', t0)).toBe(true)
    expect(store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_1', t0 + 5_000)).toBe(false)
    // Different app sees the same message id independently.
    expect(store.markMessageSeen('cli_a1b2c3d4e5f60002', 'om_1', t0 + 5_000)).toBe(true)
    // Past 7-day TTL, same message id is accepted again.
    expect(
      store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_1', t0 + LARK_SEEN_MESSAGE_TTL_MS + 1)
    ).toBe(true)
  })

  it('stores and looks up threads by threadId or rootMessageId and tracks seen people', () => {
    const store = makeStore()

    store.upsertThread({
      appId: 'cli_a1b2c3d4e5f60001',
      threadId: 'omt_1',
      rootMessageId: 'om_root_1',
      chatId: 'oc_group_1',
      botId: 'bot-scout',
      now: 100
    })

    expect(store.findThread('cli_a1b2c3d4e5f60001', { threadId: 'omt_1' })).toMatchObject({
      botId: 'bot-scout',
      rootMessageId: 'om_root_1'
    })
    expect(store.findThread('cli_a1b2c3d4e5f60001', { rootMessageId: 'om_root_1' })).toMatchObject({
      threadId: 'omt_1',
      botId: 'bot-scout'
    })
    expect(store.findThread('cli_a1b2c3d4e5f60002', { threadId: 'omt_1' })).toBeNull()

    store.recordSeenPerson('cli_a1b2c3d4e5f60001', 'ou_sam', 'Sam', 200)
    store.recordSeenPerson('cli_a1b2c3d4e5f60001', 'ou_sam', '', 300)
    expect(store.listSeenPeople('cli_a1b2c3d4e5f60001')).toEqual([
      { appId: 'cli_a1b2c3d4e5f60001', openId: 'ou_sam', name: 'Sam', lastSeenAt: 300 }
    ])
  })

  it('purges only the target app state on disconnect or bot deletion', () => {
    const store = makeStore()

    store.upsertThread({
      appId: 'cli_a1b2c3d4e5f60001',
      threadId: 'omt_1',
      rootMessageId: 'om_1',
      chatId: 'oc_1',
      botId: 'bot-scout'
    })
    store.upsertThread({
      appId: 'cli_a1b2c3d4e5f60002',
      threadId: 'omt_2',
      rootMessageId: 'om_2',
      chatId: 'oc_2',
      botId: 'bot-pip'
    })
    store.recordSeenPerson('cli_a1b2c3d4e5f60001', 'ou_1', 'Ada')
    store.recordSeenPerson('cli_a1b2c3d4e5f60002', 'ou_2', 'Lin')
    store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_m1')

    store.purgeApp('cli_a1b2c3d4e5f60001')

    expect(store.listThreadsForApp('cli_a1b2c3d4e5f60001')).toEqual([])
    expect(store.listSeenPeople('cli_a1b2c3d4e5f60001')).toEqual([])
    expect(store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_m1')).toBe(true)

    expect(store.listThreadsForApp('cli_a1b2c3d4e5f60002')).toHaveLength(1)
    expect(store.listSeenPeople('cli_a1b2c3d4e5f60002')).toHaveLength(1)
  })
})
