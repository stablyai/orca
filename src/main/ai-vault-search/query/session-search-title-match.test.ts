import { expect, it } from 'vitest'
import { addSyntheticSession, openSessionSearchHarness } from './session-search-engine-test-fixture'

it('lists title and named matches ahead of message matches, by word start', async () => {
  const index = await openSessionSearchHarness('ss-title-match')
  try {
    addSyntheticSession(index.db, { id: 1, text: 'customer asks about the contract' })
    addSyntheticSession(index.db, { id: 2, text: 'security security security', rows: 3 })
    addSyntheticSession(index.db, { id: 3, text: 'unrelated' })
    addSyntheticSession(index.db, { id: 4, text: 'renamed outside the index' })
    addSyntheticSession(index.db, { id: 5, text: 'wildcards' })
    addSyntheticSession(index.db, { id: 6, text: 'other agent', agent: 'codex' })
    const retitle = index.db.prepare('UPDATE sessions SET title = ? WHERE id = ?')
    retitle.run('Legal and Security review', 1)
    retitle.run('Email digest', 3)
    retitle.run('Привет МИР', 5)
    retitle.run('Security audit', 6)
    const ids = (query: string, request = {}): string[] =>
      index.engine.search({ query, ...request }).hits.map((hit) => hit.sessionId)

    expect(ids('security')).toEqual(['6', '1', '2'])
    expect(ids('security', { filters: { agents: ['claude'] } })).toEqual(['1', '2'])
    expect(ids('security', { namedSessions: [{ agent: 'claude', sessionId: '4' }] })).toEqual([
      '6',
      '4',
      '1',
      '2'
    ])
    // "ai" is inside "Email" but starts no word there.
    expect(ids('ai')).toEqual([])
    // SQLite folds ASCII only; the other case of a Cyrillic title still matches.
    expect(ids('привет мир')).toEqual(['5'])
    // A NUL inside a word must not end the index query early and fail the search.
    expect(ids('legal\0and')).toEqual([])
  } finally {
    await index.close()
  }
})

it('keeps the newest title matches within their share, without dropping a message hit or a named session', async () => {
  // Six candidates leave two for title matches that have no message hit.
  const index = await openSessionSearchHarness('ss-title-share', { sessionCandidateLimit: 6 })
  try {
    // Stored oldest last, as a first index build does.
    for (const id of [1, 2, 3, 4, 5]) {
      addSyntheticSession(index.db, {
        id,
        text: 'unrelated',
        updatedAt: `2026-09-${String(20 - id).padStart(2, '0')}T00:00:00.000Z`
      })
    }
    index.db.prepare("UPDATE sessions SET title = 'Deploy notes' WHERE id <= 5").run()
    addSyntheticSession(index.db, { id: 6, text: 'deploy deploy' })
    addSyntheticSession(index.db, { id: 7, text: 'named', updatedAt: '2026-01-01T00:00:00.000Z' })

    const response = index.engine.search({
      query: 'deploy?',
      namedSessions: [{ agent: 'claude', sessionId: '7' }]
    })
    expect(response.hits.map((hit) => hit.sessionId)).toEqual(['1', '2', '7', '6'])
    expect(response.truncated.candidates).toBe(true)
  } finally {
    await index.close()
  }
})

it('indexes titles written before the title index existed and keeps it current', async () => {
  const index = await openSessionSearchHarness('ss-title-index')
  try {
    // An index file from an older build: no title index and no triggers.
    index.db.exec(
      `DROP TRIGGER session_titles_insert; DROP TRIGGER session_titles_update;
       DROP TRIGGER session_titles_delete; DROP TABLE session_titles_fts`
    )
    addSyntheticSession(index.db, { id: 1, text: 'unrelated' })
    index.db.prepare("UPDATE sessions SET title = 'Legacy import' WHERE id = 1").run()
    const ids = (query: string): string[] =>
      index.engine.search({ query }).hits.map((hit) => hit.sessionId)
    const indexed = (): unknown =>
      index.db.prepare('SELECT count(*) AS rows FROM session_titles_fts').get()?.rows

    expect(ids('legacy')).toEqual(['1'])
    index.db.prepare("UPDATE sessions SET title = 'Renamed chat' WHERE id = 1").run()
    expect(ids('legacy')).toEqual([])
    expect(ids('renamed')).toEqual(['1'])
    index.db.prepare('DELETE FROM sessions WHERE id = 1').run()
    expect(indexed()).toBe(0)
  } finally {
    await index.close()
  }
})
