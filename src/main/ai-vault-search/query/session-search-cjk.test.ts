import { expect, it } from 'vitest'
import { insertSearchMessage } from '../storage/session-search-message-rows'
import { addSyntheticSession, openSessionSearchHarness } from './session-search-engine-test-fixture'

it('keeps unspaced CJK matches within a token and removes them before row ID reuse', async () => {
  const { db, engine, store, close } = await openSessionSearchHarness('ss-cjk')
  try {
    const add = (id: number, text: string) => {
      addSyntheticSession(db, { id, rows: 0, messageCount: 1 })
      insertSearchMessage(db, id, { role: 'user', text, timestamp: null })
    }

    add(1, '浙小，智的工作计划')
    add(2, '帮我整理浙小智工作计划')
    const matches = () =>
      engine
        .search({ query: '浙小智', scope: 'conversation' })
        .hits.map((hit) => [hit.sessionId, hit.evidence?.snippet])

    expect(matches()).toEqual([['2', '帮我整理[[浙小智]]工作计划']])
    store.removeFile('/synthetic/2.jsonl')
    add(3, 'Unrelated English')
    expect(matches()).toEqual([])
  } finally {
    await close()
  }
})
