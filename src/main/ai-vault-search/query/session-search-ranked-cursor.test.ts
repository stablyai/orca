import { expect, it } from 'vitest'
import { AI_VAULT_SEARCH_NAMED_SESSIONS_MAX } from '../../../shared/ai-vault/search/ai-vault-search-title-match'
import { addSyntheticSession, openSessionSearchHarness } from './session-search-engine-test-fixture'
import { SessionSearchCursorError } from './session-search-page-cursor'
import { SESSION_SEARCH_MESSAGE_CANDIDATES } from './session-search-postings'
import {
  SESSION_SEARCH_MAX_CANDIDATES,
  decodeRankedSessionSearchCursor,
  encodeRankedSessionSearchCursor
} from './session-search-ranked-cursor'

it('pages past a hit that folds every admitted duplicate', async () => {
  const index = await openSessionSearchHarness('ss-folded-cursor')
  try {
    const duplicates = SESSION_SEARCH_MESSAGE_CANDIDATES - 1
    index.db.exec('BEGIN')
    addSyntheticSession(index.db, { id: duplicates + 1, text: 'needle' })
    for (let id = 1; id <= duplicates; id++) {
      addSyntheticSession(index.db, { id, text: 'needle' })
    }
    index.db
      .prepare("UPDATE sessions SET content_hash = 'shared', content_hash_count = 2 WHERE id <= ?")
      .run(duplicates)
    index.db.exec('COMMIT')

    const first = index.engine.search({ query: 'needle', limit: 1 })
    const second = index.engine.search({ query: 'needle', limit: 1, cursor: first.page.cursor! })

    expect([...first.hits, ...second.hits].map((hit) => hit.duplicateCount ?? 1)).toEqual(
      expect.arrayContaining([1, duplicates])
    )
  } finally {
    await index.close()
  }
})

it('rejects a duplicate count above the message, title and named candidate caps', () => {
  const raw = encodeRankedSessionSearchCursor({
    v: 2,
    i: 'inc',
    g: 1,
    r: 1,
    k: 'key',
    o: 0,
    hits: [
      {
        s: 1,
        m: null,
        score: 1,
        d:
          SESSION_SEARCH_MESSAGE_CANDIDATES +
          SESSION_SEARCH_MAX_CANDIDATES +
          AI_VAULT_SEARCH_NAMED_SESSIONS_MAX +
          1
      }
    ],
    retrieval: null,
    incomplete: false,
    queryTruncated: false
  })

  expect(() => decodeRankedSessionSearchCursor(raw, 1, 1, 'key', 'inc')).toThrow(
    new SessionSearchCursorError('malformed', 1)
  )
})
