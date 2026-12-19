import { afterEach, beforeEach, expect, it } from 'vitest'
import { backfillSessionSearchCjkShadow } from './session-search-cjk-backfill'
import { identifierShadowText } from './session-search-identifier-split'
import {
  openSessionSearchHarness,
  type SessionSearchHarness
} from '../query/session-search-engine-test-fixture'

let index: SessionSearchHarness

beforeEach(async () => {
  index = await openSessionSearchHarness('ss-cjk-backfill')
})

afterEach(async () => {
  await index.close()
})

/** Index a message the way builds before CJK shadows did; returns its rowid. */
function legacyMessage(session: number, text: string): number {
  index.db
    .prepare(
      `INSERT OR IGNORE INTO sessions(id,agent,session_id,file_path,title,resume_command)
       VALUES (?, 'claude', ?, ?, 'legacy', '')`
    )
    .run(session, String(session), `/legacy/${session}.jsonl`)
  const id = Number(
    index.db.prepare("INSERT INTO messages(session_row_id,role) VALUES (?, 'user')").run(session)
      .lastInsertRowid
  )
  index.db
    .prepare('INSERT INTO messages_fts(rowid,user_text,identifiers) VALUES (?,?,?)')
    .run(id, text, identifierShadowText(text))
  return id
}

function meta(key: string): string | undefined {
  const value = index.db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value
  return typeof value === 'string' ? value : undefined
}

function found(query: string): string[] {
  return index.engine.search({ query }).hits.map((hit) => hit.sessionId)
}

it('marks an index without conversation rows done without scanning', async () => {
  await backfillSessionSearchCjkShadow(index.db, () => false)
  expect([meta('cjk_shadow_backfill_done'), meta('cjk_shadow_backfill_rowid')]).toEqual([
    '1',
    undefined
  ])
})

it('makes legacy rows searchable, including CJK that follows ASCII', async () => {
  legacyMessage(1, '整理浙小智工作计划')
  legacyMessage(2, 'React開発の手順')
  legacyMessage(3, 'see docs/日本語.md')
  const english = legacyMessage(4, 'parseConfig in src/app.ts')
  const englishIdentifiers = index.db
    .prepare('SELECT identifiers FROM messages_fts WHERE rowid = ?')
    .get(english)?.identifiers
  expect([found('浙小智'), found('開発'), found('日本語')]).toEqual([[], [], []])

  await backfillSessionSearchCjkShadow(index.db, () => false)

  expect([found('浙小智'), found('開発'), found('日本語')]).toEqual([['1'], ['2'], ['3']])
  expect(
    index.db.prepare('SELECT identifiers FROM messages_fts WHERE rowid = ?').get(english)
      ?.identifiers
  ).toBe(englishIdentifiers)
  expect(meta('cjk_shadow_backfill_done')).toBe('1')
})

it('commits an oversized row alone and resumes right after it', async () => {
  const oversized = legacyMessage(1, `浙小智${'あ'.repeat(256 * 1024)}`)
  legacyMessage(2, '整理工作计划')
  let checks = 0
  // Stop after the first page so its persisted cursor is observable.
  await backfillSessionSearchCjkShadow(index.db, () => ++checks > 2)
  expect([meta('cjk_shadow_backfill_rowid'), found('浙小智'), found('工作')]).toEqual([
    String(oversized),
    ['1'],
    []
  ])

  await backfillSessionSearchCjkShadow(index.db, () => false)
  expect(found('工作')).toEqual(['2'])
})

it('leaves a row alone when another writer replaces it before the write', async () => {
  const replaced = legacyMessage(1, '浙小智')
  legacyMessage(2, '工作计划')
  let checks = 0
  await backfillSessionSearchCjkShadow(index.db, () => {
    // The second check runs between the page read and its write transaction.
    if (++checks === 2) {
      index.db
        .prepare('UPDATE messages_fts SET user_text = ? WHERE rowid = ?')
        .run('浙江大学', replaced)
    }
    return false
  })
  expect([found('浙小智'), found('大学'), found('工作')]).toEqual([[], [], ['2']])
})
