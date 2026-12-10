import { describe, expect, it } from 'vitest'
import {
  SESSION_SEARCH_SNIPPET_MARK_CLOSE,
  SESSION_SEARCH_SNIPPET_MARK_OPEN
} from './session-search-engine-types'
import { addSyntheticSession, openSessionSearchHarness } from './session-search-engine-test-fixture'

const OPEN = SESSION_SEARCH_SNIPPET_MARK_OPEN
const CLOSE = SESSION_SEARCH_SNIPPET_MARK_CLOSE

describe('session search CJK substring retrieval', () => {
  it('matches 2-char, multi-char, single-char, Japanese, and mixed CJK/ASCII queries with source-text snippets', async () => {
    const harness = await openSessionSearchHarness('cjk-retrieval')
    try {
      addSyntheticSession(harness.db, {
        id: 1,
        role: 'user',
        text: '我们今天应该做了归因的优化，让我看看跑的归因项目'
      })
      addSyntheticSession(harness.db, {
        id: 2,
        role: 'assistant',
        text: '已完成归因优化并在 attr-evolve 上验证了新题集'
      })
      addSyntheticSession(harness.db, {
        id: 3,
        role: 'user',
        text: '这是一个完全无关的缓存锁故障'
      })
      addSyntheticSession(harness.db, {
        id: 4,
        role: 'user',
        text: '日本語の検索インデックスを修正しました'
      })
      addSyntheticSession(harness.db, {
        id: 5,
        role: 'user',
        text: 'fix auth token refresh regression in worker'
      })

      // 2-character CJK substring inside an unspaced sentence.
      const twoChar = harness.engine.search({ query: '归因' })
      expect(twoChar.hits.map((hit) => hit.sessionId).sort()).toEqual(['1', '2'])
      const hit1 = twoChar.hits.find((hit) => hit.sessionId === '1')
      expect(hit1?.evidence?.snippet).toContain(`${OPEN}归因${CLOSE}`)
      expect(hit1?.evidence?.snippet).not.toContain('我们 们今')

      // Multi-character CJK phrase matches contiguous substring only (session 2, not session 1's "归因的优化").
      const multiChar = harness.engine.search({ query: '归因优化' })
      expect(multiChar.hits.map((hit) => hit.sessionId)).toEqual(['2'])
      expect(multiChar.planner.route).toBe('phrase')
      expect(multiChar.hits[0]?.evidence?.snippet).toContain(`${OPEN}归因优化${CLOSE}`)

      // Single CJK character matches both mid-run and run-ending characters.
      const singleEnd = harness.engine.search({ query: '障' })
      expect(singleEnd.hits.map((hit) => hit.sessionId)).toEqual(['3'])
      const singleMid = harness.engine.search({ query: '锁' })
      expect(singleMid.hits.map((hit) => hit.sessionId)).toEqual(['3'])

      // Mixed CJK + ASCII identifier query without spaces.
      const mixed = harness.engine.search({ query: '归因 attr-evolve' })
      expect(mixed.hits.map((hit) => hit.sessionId)).toEqual(['2'])

      // Japanese Kanji + Kana substring search.
      const japanese = harness.engine.search({ query: '検索インデックス' })
      expect(japanese.hits.map((hit) => hit.sessionId)).toEqual(['4'])
      expect(japanese.hits[0]?.evidence?.snippet).toContain(`${OPEN}検索インデックス${CLOSE}`)

      // Conversation scope also includes CJK bigram columns.
      const conversationScope = harness.engine.search({ query: '归因', scope: 'conversation' })
      expect(conversationScope.hits.map((hit) => hit.sessionId).sort()).toEqual(['1', '2'])

      // Pure ASCII retrieval and native FTS5 highlighting remain unchanged.
      const ascii = harness.engine.search({ query: 'token refresh' })
      expect(ascii.hits.map((hit) => hit.sessionId)).toEqual(['5'])
      expect(ascii.hits[0]?.evidence?.snippet).toContain(`${OPEN}token refresh${CLOSE}`)
    } finally {
      await harness.close()
    }
  })
})
