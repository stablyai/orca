import { expect, it } from 'vitest'
import {
  AI_VAULT_TITLE_FIT,
  type AiVaultSearchNamedSession
} from '../../../shared/ai-vault/search/ai-vault-search-title-match'
import type SyncDatabase from '../../sqlite/sync-database'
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

function addTitledSession(
  db: SyncDatabase,
  id: number,
  title: string,
  text: string,
  day: number
): void {
  addSyntheticSession(db, {
    id,
    title,
    text,
    updatedAt: `2026-09-${String(day).padStart(2, '0')}T00:00:00.000Z`
  })
}

it('lists the closest title first: the whole title, then its first words, then words anywhere', async () => {
  const index = await openSessionSearchHarness('ss-title-fit')
  try {
    // The exact title is the oldest and its messages never say the word.
    addTitledSession(index.db, 1, 'Agecom', 'unrelated', 1)
    addTitledSession(index.db, 2, 'Agecom marketing video', 'agecom agecom agecom', 2)
    addTitledSession(index.db, 3, 'agecom listing page', 'unrelated', 3)
    addTitledSession(index.db, 4, 'DPA for agecom', 'agecom agecom agecom', 4)
    addTitledSession(index.db, 5, 'Notes', 'agecom', 5)
    addTitledSession(index.db, 6, 'somfy (fork)', 'somfy', 6)
    addTitledSession(index.db, 7, 'Somfy', 'unrelated', 7)
    const ids = (query: string, request = {}): string[] =>
      index.engine.search({ query, ...request }).hits.map((hit) => hit.sessionId)

    // Equally close titles keep the message score order.
    expect(ids('agecom')).toEqual(['1', '2', '3', '4', '5'])
    // A word still being typed starts the title.
    expect(ids('agecom mark')[0]).toBe('2')
    expect(ids('somfy')).toEqual(['7', '6'])
    // Newest-first sort is unchanged.
    expect(ids('agecom', { filters: { sort: 'newest' } })).toEqual(['5', '4', '3', '2', '1'])
  } finally {
    await index.close()
  }
})

it('grades a named session by the name that matched, not only by its index title', async () => {
  const index = await openSessionSearchHarness('ss-title-fit-named')
  try {
    // Session 1 is named "Agecom" in Orca; its index title is its first prompt.
    addTitledSession(index.db, 1, 'Help me draft an email', 'agecom agecom agecom agecom', 3)
    addTitledSession(index.db, 2, 'Agecom marketing video', 'unrelated', 2)
    addTitledSession(index.db, 3, 'agecom listing page', 'unrelated', 1)
    const ids = (named: AiVaultSearchNamedSession): string[] =>
      index.engine
        .search({ query: 'agecom', namedSessions: [named] })
        .hits.map((hit) => hit.sessionId)

    expect(ids({ agent: 'claude', sessionId: '1', fit: AI_VAULT_TITLE_FIT.whole })).toEqual([
      '1',
      '2',
      '3'
    ])
    // An older caller sends no fit, so the name counts as words anywhere.
    expect(ids({ agent: 'claude', sessionId: '1' })).toEqual(['2', '3', '1'])
  } finally {
    await index.close()
  }
})

it('quotes the message itself when only a piece of one of its words matches', async () => {
  const index = await openSessionSearchHarness('ss-prose-snippet')
  try {
    addSyntheticSession(index.db, {
      id: 1,
      text: 'Moved useSessionStore into src/auth/session-store.ts to fix the login.'
    })
    const snippet = (query: string): string | undefined =>
      index.engine.search({ query }).hits[0]?.evidence?.snippet

    expect(snippet('login')).toBe(
      'Moved useSessionStore into src/auth/session-store.ts to fix the [[login.]]'
    )
    expect(snippet('session')).toBe(
      'Moved [[useSessionStore]] into [[src/auth/session-store.ts]] to fix the login.'
    )
    // The path holds the whole file name, so the hook that shares two pieces stays unmarked.
    expect(snippet('session-store.ts')).toBe(
      'Moved useSessionStore into [[src/auth/session-store.ts]] to fix the login.'
    )
  } finally {
    await index.close()
  }
})
