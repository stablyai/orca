import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bumpIndexGeneration } from '../storage/session-search-index-generation'
import { insertSearchMessage, searchMessageRows } from '../storage/session-search-message-rows'
import { openSessionSearchDatabase } from '../storage/session-search-schema'
import { addSyntheticSession, openSessionSearchHarness } from './session-search-engine-test-fixture'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

async function createHarness(name: string) {
  const harness = await openSessionSearchHarness(name)
  cleanups.push(() => harness.close())
  return harness
}

describe('CJK substring indexing, retrieval, snippets, and repair', () => {
  it('matches unspaced Chinese substrings, ranks standalone tokens higher, and highlights clean prose snippets', async () => {
    const { db, engine } = await createHarness('orca-cjk-zh')
    addSyntheticSession(db, {
      id: 1,
      text: '帮我整理浙小智工作计划',
      updatedAt: '2026-12-01T00:00:00.000Z'
    })
    addSyntheticSession(db, {
      id: 2,
      text: '讨论“浙小智”需求评审',
      updatedAt: '2026-12-02T00:00:00.000Z'
    })
    bumpIndexGeneration(db)

    const hitIds = (query: string) => engine.search({ query }).hits.map((hit) => hit.sessionId)

    expect(hitIds('浙小智')).toEqual(['2', '1'])
    expect(hitIds('工作')).toEqual(['1'])
    expect(hitIds('计划')).toEqual(['1'])
    expect(hitIds('浙')).toEqual(['2', '1'])
    expect(hitIds('划')).toEqual(['1'])
    expect(hitIds('浙小智 计划')).toEqual(['1'])

    const page = engine.search({ query: '浙小智' })
    expect(page.hits.map((hit) => hit.evidence?.snippet)).toEqual([
      '讨论“[[浙小智]]”需求评审',
      '帮我整理[[浙小智]]工作计划'
    ])
    expect(page.hits[0]!.score).toBeGreaterThan(page.hits[1]!.score)

    // Real insertSearchMessage write path matches identically across user/assistant turns.
    db.prepare(
      `INSERT INTO sessions(id,agent,session_id,file_path,title,cwd,cwd_key,updated_at,message_count,resume_command)
       VALUES (3,'codex','3','/real/3.jsonl','t','/repo','/repo','2026-12-03T00:00:00.000Z',1,'resume')`
    ).run()
    insertSearchMessage(db, 3, {
      role: 'assistant',
      text: '已完成整理浙小智工作计划的摘要',
      timestamp: '2026-12-03T00:00:00.000Z'
    })
    bumpIndexGeneration(db)
    const assistantPage = engine.search({ query: '整理浙小智', filters: { sort: 'newest' } })
    expect(assistantPage.hits.map((hit) => hit.sessionId)).toEqual(['3', '1'])
    expect(assistantPage.hits[0]?.evidence?.snippet).toBe('已完成[[整理浙小智]]工作计划的摘要')
  })

  it('highlights the original spelling of unicode61 matches inside mixed tokens', async () => {
    const { db, engine } = await createHarness('orca-cjk-diacritics')
    addSyntheticSession(db, { id: 1, text: '用café写' })
    addSyntheticSession(db, { id: 2, text: '用cafe写' })
    addSyntheticSession(db, { id: 3, text: '用q\u0301uery写' })
    bumpIndexGeneration(db)
    expect(engine.search({ query: 'query' }).hits[0]?.evidence?.snippet).toBe('用[[q\u0301uery]]写')
    for (const query of ['cafe', 'café']) {
      const hits = engine.search({ query }).hits
      expect
        .soft(hits.map((hit) => hit.evidence?.snippet).sort())
        .toEqual(['用[[cafe]]写', '用[[café]]写'])
    }
  })

  it('indexes composed Hangul only at primary and bridge edges without rewriting prose', async () => {
    const { db, engine } = await createHarness('orca-cjk-hangul-cut')
    const sources = [
      `${'甲'.repeat(7999)}가\u11a8나`,
      `${'甲'.repeat(7998)}\u1100\u1161\u11a8나`,
      `${'甲'.repeat(7999)}\u1100\u1161\u11a8나`,
      `${'甲'.repeat(10047)}가\u11a8나`,
      `${'甲'.repeat(5951)}가\u11a8나${'甲'.repeat(3000)}`,
      `${'甲'.repeat(7999)}가\u11a8${'a'.repeat(7994)}😀xyz😀${'z'.repeat(100)}`
    ]
    for (const [i, text] of sources.entries()) {
      addSyntheticSession(db, { id: i + 1, rows: 0 })
      const rows = Array.from(searchMessageRows([{ role: 'user', text, timestamp: null }]))
      expect(rows[0]!.text).toBe(text.slice(0, 8000))
      expect(rows[2]!.text).toBe(text.slice(8000, 16000))
      if (text.length > 16000) {
        expect(rows[3]!.text).toBe(text.slice(16000))
      }
      for (const row of rows) {
        insertSearchMessage(db, i + 1, row)
      }
    }
    bumpIndexGeneration(db)
    const ids = (query: string) =>
      engine
        .search({ query })
        .hits.map((hit) => hit.sessionId)
        .sort()
    expect.soft(ids('甲각')).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(ids('xyz')).toEqual(['6'])
    for (const query of ['가', '\u1100', '甲가', '甲\u1100', '\u11a8나', '\u1161\u11a8나']) {
      expect.soft(ids(query)).toEqual([])
    }
  })

  it('retains mixed Hangul phrase priority and prose-only matches while repairing', async () => {
    const { db, engine } = await createHarness('orca-cjk-hangul-phrase')
    addSyntheticSession(db, { id: 1, text: 'react가' })
    addSyntheticSession(db, { id: 2, text: 'react other 가' })
    addSyntheticSession(db, { id: 3, text: '가' })
    db.prepare("UPDATE messages_fts SET identifiers = '' WHERE rowid = ?").run(3)
    bumpIndexGeneration(db)
    expect(engine.search({ query: 'react 가' }).hits.map((hit) => hit.sessionId)).toEqual(['1'])
    expect(engine.search({ query: '\u1100\u1161' }).hits.map((hit) => hit.sessionId)).toContain('3')
  })

  it('matches Japanese, NFD/NFC kana, Korean syllables, and surrogate-pair Han characters', async () => {
    const { db, engine } = await createHarness('orca-cjk-ja-ko')
    addSyntheticSession(db, { id: 1, text: '東京タワーの設計図と人々を見る' })
    addSyntheticSession(db, { id: 2, text: 'カ\u3099ラスの窓' })
    addSyntheticSession(db, { id: 3, text: '서울특별시청에서회의진행' })
    addSyntheticSession(db, { id: 4, text: '神田𠮷野家ランチ' })
    bumpIndexGeneration(db)

    expect(
      engine.search({ query: 'タワー' }).hits.map((h) => [h.sessionId, h.evidence?.snippet])
    ).toEqual([['1', '東京[[タワー]]の設計図と人々を見る']])
    expect(engine.search({ query: '人々' }).hits.map((h) => h.sessionId)).toEqual(['1'])
    expect(
      engine.search({ query: 'ガラス' }).hits.map((h) => [h.sessionId, h.evidence?.snippet])
    ).toEqual([['2', '[[ガラス]]の窓']])
    expect(
      engine.search({ query: '특별시' }).hits.map((h) => [h.sessionId, h.evidence?.snippet])
    ).toEqual([['3', '서울[[특별시]]청에서회의진행']])
    expect(engine.search({ query: '시청' }).hits.map((h) => h.sessionId)).toEqual(['3'])
    expect(
      engine.search({ query: '𠮷野家' }).hits.map((h) => [h.sessionId, h.evidence?.snippet])
    ).toEqual([['4', '神田[[𠮷野家]]ランチ']])
  })

  it('bridges hard CJK cuts while preserving mixed-token boundaries and later ASCII matches', async () => {
    const { db, engine } = await createHarness('orca-cjk-chunk-boundaries')
    const source = `${'甲'.repeat(7999)}𠮷岡町`
    const cases = [
      [1, source],
      [2, `${'a'.repeat(5952)}react浙${'甲'.repeat(2075)}`],
      [3, `${'甲'.repeat(13946)}浙reactors${'甲'.repeat(3000)}`],
      [4, `${'甲'.repeat(8000)}${'a'.repeat(5946)}😀unmistakable😀${'z'.repeat(3000)}`]
    ] as const
    for (const [id, text] of cases) {
      addSyntheticSession(db, { id, rows: 0 })
      const rows = Array.from(searchMessageRows([{ role: 'user', text, timestamp: null }]))
      for (const row of rows) {
        expect(row.text.length).toBeLessThanOrEqual(8000)
        insertSearchMessage(db, id, row)
      }
      if (id === 1) {
        expect(rows).toHaveLength(3)
        expect(rows[0]?.text).toBe(source.slice(0, 8000))
        expect(rows[2]?.text).toBe(source.slice(8000))
      }
    }
    bumpIndexGeneration(db)

    for (const scope of ['all', 'conversation'] as const) {
      const hits = engine.search({ query: '𠮷岡町', scope }).hits
      expect(hits.map((hit) => hit.sessionId)).toEqual(['1'])
      expect(hits[0]?.evidence?.snippet).toContain('[[𠮷岡町]]')
      expect(engine.search({ query: 'react浙', scope }).hits).toEqual([])
      expect(engine.search({ query: '浙react', scope }).hits).toEqual([])
      expect(
        engine.search({ query: 'unmistakable', scope }).hits.map((hit) => hit.sessionId)
      ).toEqual(['4'])
    }
  })

  it('keeps overlapping bigrams out of phrase priority without losing mixed identifier phrases', async () => {
    const { db, engine } = await createHarness('orca-cjk-overlap')
    addSyntheticSession(db, { id: 1, text: '甲乙丙' })
    addSyntheticSession(db, { id: 2, text: '甲乙 中间 乙丙' })
    addSyntheticSession(db, { id: 3, text: 'react浙小智' })
    bumpIndexGeneration(db)
    const hits = engine.search({ query: '甲乙 乙丙', scope: 'all' })
    expect(hits.planner.route).toBe('and')
    expect(hits.hits.map((hit) => hit.sessionId).sort()).toEqual(['1', '2'])
    const mixed = engine.search({ query: 'react 浙小', scope: 'all' })
    expect(mixed.planner.route).toBe('phrase')
    expect(mixed.hits.map((hit) => hit.sessionId)).toEqual(['3'])
    addSyntheticSession(db, { id: 4, text: '甲乙 乙丙' })
    bumpIndexGeneration(db)
    expect(
      engine.search({ query: '甲乙 乙丙', scope: 'all' }).hits.map((hit) => hit.sessionId)
    ).toEqual(['4'])
  })

  it('bridges decomposed kana and keeps cut ASCII fragments out of primary CJK shadows', async () => {
    const { db, engine } = await createHarness('orca-cjk-primary-edges')
    for (const [id, text] of [
      [1, `${'甲'.repeat(7997)}カ\u3099ラス`],
      [2, `${'a'.repeat(8000)}react浙小智`],
      [3, `${'甲'.repeat(7994)}浙reactors甲`],
      [4, `${'a'.repeat(7999)}𐐀react浙水`],
      [5, `${'甲'.repeat(7997)}カ\u3099react`],
      [6, `${'甲'.repeat(7999)}カ\u3099ラス`],
      [7, `${'甲'.repeat(7997)}カ\u3099${'甲'.repeat(2047)}カ\u3099ラス`],
      [8, `${'甲'.repeat(7999)}カ\u3099${'a'.repeat(7994)}😀xyz😀${'z'.repeat(100)}`]
    ] as const) {
      addSyntheticSession(db, { id, rows: 0 })
      for (const row of searchMessageRows([{ role: 'user', text, timestamp: null }])) {
        insertSearchMessage(db, id, row)
      }
    }
    bumpIndexGeneration(db)
    for (const scope of ['all', 'conversation'] as const) {
      const ids = (query: string) =>
        engine.search({ query, scope }).hits.map((hit) => hit.sessionId)
      expect.soft(ids('甲カ')).toEqual([])
      expect.soft(ids('甲ガ')).toContain('8')
      expect.soft(ids('xyz')).toEqual(['8'])
      expect.soft(ids('浙水')).toEqual(['4'])
      expect.soft(ids('ガラス').sort()).toEqual(['1', '6', '7'])
      expect.soft(ids('react浙')).toEqual([])
      expect.soft(ids('浙react')).toEqual([])
      if (scope === 'conversation') {
        expect(ids('react')).not.toContain('2')
      }
      expect.soft(ids('浙小智')).toEqual(['2'])
      expect.soft(ids('甲浙')).toEqual(['3'])
      expect.soft(ids('浙reactors')).toEqual(['3'])
    }
  })

  it('matches mixed CJK + ASCII/path queries and prioritizes exact mixed phrase over OR hits', async () => {
    const { db, engine } = await createHarness('orca-cjk-mixed')
    addSyntheticSession(db, {
      id: 1,
      text: '用react写一个浙小智API接口',
      updatedAt: '2026-12-01T00:00:00.000Z'
    })
    addSyntheticSession(db, {
      id: 2,
      text: '更新docs/浙小智-计划.md文档',
      updatedAt: '2026-12-02T00:00:00.000Z'
    })
    addSyntheticSession(db, {
      id: 3,
      text: '整理浙小智API接口文档',
      updatedAt: '2026-12-03T00:00:00.000Z'
    })
    addSyntheticSession(db, {
      id: 4,
      text: 'Unrelated API documentation only',
      updatedAt: '2026-12-04T00:00:00.000Z'
    })
    bumpIndexGeneration(db)

    expect(engine.search({ query: '浙小智API' }).hits.map((h) => h.sessionId)).toEqual(['3', '1'])
    expect(engine.search({ query: 'API接' }).hits.map((h) => h.sessionId)).toEqual(['3', '1'])
    expect(engine.search({ query: 'docs/浙小智' }).hits.map((h) => h.sessionId)).toEqual(['2'])
    expect(engine.search({ query: '浙小智-计划' }).hits.map((h) => h.sessionId)).toEqual(['2'])
    expect(engine.search({ query: 'react' }).hits.map((h) => h.sessionId)).toEqual(['1'])
    expect(engine.search({ query: 'react' }).hits[0]?.evidence?.snippet).toBe(
      '用[[react]]写一个浙小智API接口'
    )

    const exactMixed = engine.search({ query: '整理浙小智API接口文档' })
    expect(exactMixed.hits.map((h) => h.sessionId)).toEqual(['3'])
    expect(exactMixed.hits[0]?.evidence?.snippet).toBe('[[整理浙小智API接口文档]]')

    const mixedMulti = engine.search({ query: 'react 浙小智' })
    expect(mixedMulti.planner.route).toBe('and')
    expect(mixedMulti.hits.map((h) => h.sessionId)).toEqual(['1'])
    expect(mixedMulti.hits[0]?.evidence?.snippet).toBe('用[[react]]写一个[[浙小智]]API接口')

    // Mixed ASCII+CJK terms must still enforce ASCII word boundaries when highlighting OR fallbacks.
    addSyntheticSession(db, {
      id: 5,
      text: 'preact浙小智 fallback token',
      updatedAt: '2026-12-05T00:00:00.000Z'
    })
    bumpIndexGeneration(db)
    const mixedOr = engine.search({ query: 'react浙小智 fallback' })
    const hit5 = mixedOr.hits.find((h) => h.sessionId === '5')
    expect(hit5?.evidence?.snippet).toBe('preact浙小智 [[fallback]] token')
  })

  it('blocks false matches across spaces, punctuation, and separator barriers', async () => {
    const { db, engine } = await createHarness('orca-cjk-barriers')
    addSyntheticSession(db, { id: 1, text: '浙小，小智' })
    addSyntheticSession(db, { id: 2, text: '提交PR，整理浙小智' })
    addSyntheticSession(db, { id: 3, text: 'foo_bar 整理浙小智' })
    addSyntheticSession(db, { id: 4, text: 'API接口' })
    addSyntheticSession(db, { id: 5, text: '浙小智，计划' })
    bumpIndexGeneration(db)

    expect(engine.search({ query: '浙小智' }).hits.map((h) => h.sessionId)).toEqual(['5', '3', '2'])
    expect(engine.search({ query: 'PR整理' }).hits).toHaveLength(0)
    expect(engine.search({ query: 'bar整理' }).hits).toHaveLength(0)
    expect(engine.search({ query: 'API口' }).hits).toHaveLength(0)
    expect(engine.search({ query: '浙小智-计划' }).hits).toHaveLength(0)
  })

  it('keeps conversation scope isolated from tool output and ASCII identifier tokens while scoring CJK hits', async () => {
    const { db, engine } = await createHarness('orca-cjk-scope')
    addSyntheticSession(db, {
      id: 1,
      text: 'foo_bar 整理浙小智工作计划',
      toolText: '工具内部日志'
    })
    addSyntheticSession(db, {
      id: 2,
      role: 'tool',
      text: '工具调用浙小智详情'
    })
    addSyntheticSession(db, {
      id: 3,
      role: 'user',
      text: 'english message only',
      toolText: '整理浙小智日志'
    })
    bumpIndexGeneration(db)

    const convCjk = engine.search({ query: '浙小智', scope: 'conversation' })
    expect(convCjk.hits.map((h) => [h.sessionId, h.evidence?.snippet])).toEqual([
      ['1', 'foo_bar 整理[[浙小智]]工作计划']
    ])
    expect(convCjk.hits[0]!.score).toBeGreaterThan(0)

    expect(engine.search({ query: '工具', scope: 'conversation' }).hits).toHaveLength(0)
    expect(engine.search({ query: 'foo', scope: 'conversation' }).hits).toHaveLength(0)
    expect(engine.search({ query: 'foo', scope: 'all' }).hits.map((h) => h.sessionId)).toEqual([
      '1'
    ])
    expect(engine.search({ query: 'foo', scope: 'all' }).hits[0]?.evidence?.snippet).toBe(
      '[[foo]]_bar 整理浙小智工作计划'
    )
  })

  it('keeps identifier-only highlights free of CJK index tokens', async () => {
    const { db, engine } = await createHarness('orca-cjk-identifiers')
    addSyntheticSession(db, { id: 1, text: 'serverConfig 整理工作计划' })
    addSyntheticSession(db, { id: 2, text: 'serverConfig' })
    bumpIndexGeneration(db)
    const snippets = engine
      .search({ query: 'config', scope: 'all' })
      .hits.map((hit) => hit.evidence?.snippet)
    expect(snippets).toEqual(['serverconfig server [[config]]', 'serverconfig server [[config]]'])
  })

  it('skips nonsensical typo repair on zero-hit CJK terms and preserves pagination snippets', async () => {
    const { db, engine } = await createHarness('orca-cjk-typo-cursor')
    addSyntheticSession(db, {
      id: 1,
      text: 'hello world first',
      updatedAt: '2026-12-01T00:00:00.000Z'
    })
    addSyntheticSession(db, {
      id: 2,
      text: 'hello world second',
      updatedAt: '2026-12-02T00:00:00.000Z'
    })
    addSyntheticSession(db, {
      id: 3,
      text: '整理浙小智方案一',
      updatedAt: '2026-12-03T00:00:00.000Z'
    })
    addSyntheticSession(db, {
      id: 4,
      text: '整理浙小智方案二',
      updatedAt: '2026-12-04T00:00:00.000Z'
    })
    bumpIndexGeneration(db)

    const missing = engine.search({ query: '不存在的中文关键词' })
    expect(missing.hits).toHaveLength(0)
    expect(missing.planner.route).toBe('or')
    expect(missing.planner.repairedTerms).toBeUndefined()

    const page1 = engine.search({ query: '浙小智', limit: 1 })
    expect(page1.hits.map((h) => h.sessionId)).toEqual(['4'])
    expect(page1.hits[0]?.evidence?.snippet).toBe('整理[[浙小智]]方案二')
    expect(page1.page.hasMore).toBe(true)

    const page2 = engine.search({ query: '浙小智', limit: 1, cursor: page1.page.cursor! })
    expect(page2.hits.map((h) => [h.sessionId, h.evidence?.snippet])).toEqual([
      ['3', '整理[[浙小智]]方案一']
    ])

    // Long unspaced Chinese paragraph crops cleanly around the match rather than dumping the whole token.
    const longPrefix = '背景说明'.repeat(25)
    const longSuffix = '后续验证'.repeat(40)
    addSyntheticSession(db, {
      id: 5,
      text: `${longPrefix}关键浙小智目标${longSuffix}`,
      updatedAt: '2026-12-05T00:00:00.000Z'
    })
    bumpIndexGeneration(db)
    const cropped = engine.search({ query: '关键浙小智目标' })
    const snippet = cropped.hits[0]?.evidence?.snippet ?? ''
    expect(cropped.hits.map((h) => h.sessionId)).toEqual(['5'])
    expect(snippet.startsWith('…')).toBe(true)
    expect(snippet.endsWith('…')).toBe(true)
    expect(snippet).toContain('[[关键浙小智目标]]')
    expect(cropped.hits[0]?.evidence?.snippetTruncated).toBeUndefined()
  })

  it('marks pre-existing CJK transcripts once without invalidating English-only or tool-only files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-cjk-search-repair-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const dbPath = join(root, 'search.sqlite')
    let db = openSessionSearchDatabase(dbPath)
    try {
      const insertSession = db.prepare(
        'INSERT INTO sessions(agent, session_id, file_path, title, resume_command) VALUES (?, ?, ?, ?, ?)'
      )
      const insertFile = db.prepare(
        'INSERT INTO files(path, byte_offset, mtime_ms, session_row_id) VALUES (?, 100, 1, ?)'
      )
      const insertMessage = db.prepare(
        'INSERT INTO messages(session_row_id, role, ts) VALUES (?, ?, ?)'
      )
      const insertFts = db.prepare(
        'INSERT INTO messages_fts(rowid, user_text, assistant_text, tool_text, identifiers) VALUES (?, ?, ?, ?, ?)'
      )

      const seed = (
        path: string,
        title: string,
        role: string,
        userText: string,
        assistantText: string,
        toolText: string
      ) => {
        const sessionId = insertSession.run('codex', path, path, title, 'resume').lastInsertRowid
        insertFile.run(path, sessionId)
        const msgId = insertMessage.run(sessionId, role, '2026-12-01T00:00:00.000Z').lastInsertRowid
        insertFts.run(msgId, userText, assistantText, toolText, '')
      }

      seed('/en.jsonl', 'English thread', 'user', 'hello world terminal reattach', '', '')
      seed('/zh.jsonl', 'Chinese thread', 'user', '帮我整理浙小智工作计划', '', '')
      seed('/ja.jsonl', 'Japanese thread', 'assistant', '', '東京タワーの設計図', '')
      seed('/ko.jsonl', 'Korean thread', 'user', '서울특별시청회의', '', '')
      seed('/mixed-body.jsonl', 'English mixed timeout', 'user', 'fix react浙小智 timeout', '', '')
      seed('/mixed-title.jsonl', 'api接口', 'user', 'English body', '', '')
      seed('/tool-zh.jsonl', 'Tool only', 'tool', '', '', '工具输出中文')

      seed('/nul-user', 'A', 'user', 'a\0\0浙小智', '', '')
      seed('/nul-assistant', 'A', 'assistant', '', 'a\0東京', '')
      seed('/nul-title', 'api\0接口', 'user', 'text', '', '')
      seed('/nul-english', 'x\0y', 'user', 'text\0test', '', '')
      seed('/vai', 'A', 'user', 'a\0\uA500', '', '')
      seed('/lisu', 'A', 'assistant', '', '\uA4D0', '')
      seed('/javanese', '\uA980', 'user', 'text', '', '')
      seed('/mark', 'A', 'user', '\uFF70', '', '')
      seed('/kana.jsonl', 'Supplementary kana', 'user', '𛀀𛀀𛀀𛀀', '', '')
      db.prepare('DELETE FROM meta WHERE key = ?').run('cjk_search_files_version')
      db.close()

      db = openSessionSearchDatabase(dbPath)
      const repairPaths = () =>
        db
          .prepare(
            'SELECT path FROM files JOIN cjk_rebuild_sessions ON session_row_id = id ORDER BY path'
          )
          .all()
          .map((row) => row.path)
      expect(repairPaths()).toEqual([
        '/ja.jsonl',
        '/kana.jsonl',
        '/ko.jsonl',
        '/mark',
        '/mixed-body.jsonl',
        '/mixed-title.jsonl',
        '/nul-assistant',
        '/nul-title',
        '/nul-user',
        '/zh.jsonl'
      ])
      // A v8 rollback must still see all complete file cursors until the new rows commit.
      expect(db.prepare('SELECT path, byte_offset FROM files ORDER BY path').all()).toEqual([
        { path: '/en.jsonl', byte_offset: 100 },
        { path: '/ja.jsonl', byte_offset: 100 },
        { path: '/javanese', byte_offset: 100 },
        { path: '/kana.jsonl', byte_offset: 100 },
        { path: '/ko.jsonl', byte_offset: 100 },
        { path: '/lisu', byte_offset: 100 },
        { path: '/mark', byte_offset: 100 },
        { path: '/mixed-body.jsonl', byte_offset: 100 },
        { path: '/mixed-title.jsonl', byte_offset: 100 },
        { path: '/nul-assistant', byte_offset: 100 },
        { path: '/nul-english', byte_offset: 100 },
        { path: '/nul-title', byte_offset: 100 },
        { path: '/nul-user', byte_offset: 100 },
        { path: '/tool-zh.jsonl', byte_offset: 100 },
        { path: '/vai', byte_offset: 100 },
        { path: '/zh.jsonl', byte_offset: 100 }
      ])

      db.prepare('DELETE FROM cjk_rebuild_sessions').run()
      db.prepare('UPDATE files SET byte_offset = 250').run()
      db.close()
      db = openSessionSearchDatabase(dbPath)
      expect(db.prepare('SELECT DISTINCT byte_offset FROM files').all()).toEqual([
        { byte_offset: 250 }
      ])
      // A downgraded writer still inserts plain v8 rows without clearing the repair marker.
      const legacy = db
        .prepare("INSERT INTO messages(session_row_id,role) VALUES (1,'user')")
        .run().lastInsertRowid
      db.prepare(
        "INSERT INTO messages_fts(rowid,user_text,assistant_text,tool_text,identifiers) VALUES (?, ?, '', '', '')"
      ).run(legacy, 'A\0回退后新消息')
      db.close()
      db = openSessionSearchDatabase(dbPath)
      expect(repairPaths()).toEqual(['/en.jsonl'])
      expect(db.prepare('SELECT DISTINCT byte_offset FROM files').all()).toEqual([
        { byte_offset: 250 }
      ])
    } finally {
      db.close()
    }
  })
})
