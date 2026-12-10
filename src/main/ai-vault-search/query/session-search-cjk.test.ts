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
        text: '日本語の検索インデックスとサーバー接続を修正しました'
      })
      addSyntheticSession(harness.db, {
        id: 5,
        role: 'user',
        text: 'fix auth token refresh regression in worker'
      })
      addSyntheticSession(harness.db, {
        id: 6,
        role: 'user',
        text: 'サンプルコードを確認する'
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

      // Mixed CJK + ASCII identifier query.
      const mixed = harness.engine.search({ query: '归因 attr-evolve' })
      expect(mixed.hits.map((hit) => hit.sessionId)).toEqual(['2'])

      // Japanese Kanji + Kana + prolonged sound mark (ー) substring search without false positives.
      const japanese = harness.engine.search({ query: '検索インデックス' })
      expect(japanese.hits.map((hit) => hit.sessionId)).toEqual(['4'])
      expect(japanese.hits[0]?.evidence?.snippet).toContain(`${OPEN}検索インデックス${CLOSE}`)

      const prolonged = harness.engine.search({ query: 'サーバー' })
      expect(prolonged.hits.map((hit) => hit.sessionId)).toEqual(['4'])
      expect(prolonged.hits[0]?.evidence?.snippet).toContain(`${OPEN}サーバー${CLOSE}`)

      // Conversation scope also searches CJK bigram index.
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

  it('keeps single CJK runs atomic without bigram OR fallback, preserves mixed-script exact matches, aligns expanding case-fold highlights, and preserves ASCII BM25 scores', async () => {
    const harness = await openSessionSearchHarness('cjk-invariants')
    try {
      // Only non-contiguous "归因的优化" exists: querying "归因优化" must NOT fall back to ORing bigrams.
      addSyntheticSession(harness.db, {
        id: 1,
        role: 'user',
        text: '我们今天做了归因的优化'
      })
      expect(harness.engine.search({ query: '归因优化' }).hits).toEqual([])
      // Separate space-delimited CJK terms still match via AND.
      expect(
        harness.engine.search({ query: '归因 优化' }).hits.map((hit) => hit.sessionId)
      ).toEqual(['1'])

      // Mixed-script exact token (修复api) and unspaced embedded form (需要修复api超时) both match alongside spaced (修复 api).
      addSyntheticSession(harness.db, { id: 2, role: 'user', text: '修复api' })
      addSyntheticSession(harness.db, { id: 3, role: 'user', text: '修复 api' })
      addSyntheticSession(harness.db, { id: 7, role: 'user', text: '需要修复api超时' })
      const mixedExact = harness.engine.search({ query: '修复api' })
      expect(mixedExact.hits.map((hit) => hit.sessionId).sort()).toEqual(['2', '3', '7'])
      expect(mixedExact.hits[0]?.sessionId).toBe('2')

      // Expanding case-fold (Turkish İ -> i\u0307) must not shift CJK highlight offsets.
      addSyntheticSession(harness.db, { id: 4, role: 'user', text: 'İ归因项目排查' })
      const turkish = harness.engine.search({ query: '归因' })
      const turkishHit = turkish.hits.find((hit) => hit.sessionId === '4')
      expect(turkishHit?.evidence?.snippet).toContain(`${OPEN}归因${CLOSE}`)

      // Synthetic CJK bigrams live in messages_cjk_fts so ASCII BM25 length normalization is unchanged.
      addSyntheticSession(harness.db, {
        id: 5,
        role: 'user',
        text: 'alpha 中文字符 x',
        updatedAt: '2026-09-10T00:00:00.000Z'
      })
      addSyntheticSession(harness.db, {
        id: 6,
        role: 'user',
        text: 'alpha foo bar',
        updatedAt: '2026-09-10T00:00:00.000Z'
      })
      const scores = harness.db
        .prepare(
          `SELECT m.session_row_id AS id, -bm25(messages_fts, 3.0, 2.0, 1.0, 1.0) AS score
           FROM messages_fts
           JOIN messages m ON m.id = messages_fts.rowid
           WHERE messages_fts MATCH '"alpha"'
           ORDER BY m.session_row_id`
        )
        .all()
        .map((row) => ({ id: Number(row.id), score: Number(row.score) }))
      expect(scores.map((row) => row.id)).toEqual([5, 6])
      expect(scores[0]!.score).toBeCloseTo(scores[1]!.score, 10)
    } finally {
      await harness.close()
    }
  })

  it('handles punctuated CJK tokens, planned OR fallback terms, ASCII typo repair in mixed queries, accented mixed tokens, and long CJK snippets', async () => {
    const harness = await openSessionSearchHarness('cjk-edge-cases')
    try {
      // Punctuation-bearing CJK tokens (中文-, /中文).
      addSyntheticSession(harness.db, { id: 1, role: 'user', text: '测试 中文- 和 /中文 路径' })
      expect(harness.engine.search({ query: '中文-' }).hits.map((hit) => hit.sessionId)).toEqual([
        '1'
      ])
      expect(harness.engine.search({ query: '/中文' }).hits.map((hit) => hit.sessionId)).toEqual([
        '1'
      ])

      // Fallback OR uses plan.terms (includes identifier pieces, excludes stop words).
      addSyntheticSession(harness.db, { id: 2, role: 'user', text: 'attr only entry' })
      addSyntheticSession(harness.db, { id: 3, role: 'user', text: 'the unrelated note' })
      expect(
        harness.engine.search({ query: '不存在词 attr-evolve' }).hits.map((hit) => hit.sessionId)
      ).toEqual(['2'])
      expect(
        harness.engine
          .search({ query: '不存在词 the missingword' })
          .hits.map((hit) => hit.sessionId)
      ).toEqual([])
      // Stop-word filtering collapsing plan.terms to a single CJK term still matches in OR fallback.
      expect(
        harness.engine.search({ query: '中文 and 中文' }).hits.map((hit) => hit.sessionId)
      ).toEqual(['1'])

      // Mixed query retains ASCII typo repair (schedul -> scheduler) when exact/AND fails.
      addSyntheticSession(harness.db, { id: 4, role: 'user', text: 'scheduler job alpha' })
      addSyntheticSession(harness.db, { id: 5, role: 'user', text: 'scheduler job beta' })
      const repaired = harness.engine.search({ query: '不存在词 schedul' })
      expect(repaired.hits.map((hit) => hit.sessionId).sort()).toEqual(['4', '5'])
      expect(repaired.planner.route).toBe('typo+or')

      // Accented non-CJK letters in unspaced mixed text (需要修复café超时).
      addSyntheticSession(harness.db, { id: 6, role: 'user', text: '需要修复café超时' })
      expect(harness.engine.search({ query: '修复café' }).hits.map((hit) => hit.sessionId)).toEqual(
        ['6']
      )

      // CJK query longer than the 180-code-point snippet window still yields a marked snippet.
      const longQuery = '中'.repeat(200)
      addSyntheticSession(harness.db, { id: 7, role: 'user', text: `前${longQuery}后` })
      const longResult = harness.engine.search({ query: longQuery })
      expect(longResult.hits.map((hit) => hit.sessionId)).toEqual(['7'])
      expect(longResult.hits[0]?.evidence?.snippet).toContain(OPEN)
      expect(longResult.hits[0]?.evidence?.snippet).toContain(CLOSE)
    } finally {
      await harness.close()
    }
  })
})
