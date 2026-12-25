import { expect, it } from 'vitest'
import { addMissingSessionSearchColumns } from '../storage/session-search-schema'
import { addSyntheticSession, openSessionSearchHarness } from './session-search-engine-test-fixture'

it('leaves background runs out before paging, only for a request that asks', async () => {
  const harness = await openSessionSearchHarness('background-run-filter')
  try {
    // An index built before both added columns: its rows must read as not background.
    harness.db.exec('ALTER TABLE files DROP COLUMN prefix_hash')
    harness.db.exec('ALTER TABLE sessions DROP COLUMN background_run')
    for (const id of [1, 2, 3]) {
      addSyntheticSession(harness.db, { id })
    }
    addMissingSessionSearchColumns(harness.db)
    expect(harness.db.prepare('SELECT DISTINCT prefix_hash FROM files').all()).toEqual([
      { prefix_hash: null }
    ])
    harness.db.prepare('UPDATE sessions SET background_run = 1 WHERE id != 1').run()

    for (const query of ['needle', 'fixture', 'path:synthetic']) {
      const filtered = harness.engine.search({
        query,
        limit: 1,
        filters: { sort: 'newest', excludeBackgroundRuns: true }
      })
      expect(filtered.hits.map((hit) => hit.sessionId)).toEqual(['1'])
      expect(filtered.page.hasMore).toBe(false)
      expect(harness.engine.search({ query }).hits).toHaveLength(3)
    }

    const first = harness.engine.search({ query: 'needle', limit: 1 })
    expect(() =>
      harness.engine.search({
        query: 'needle',
        cursor: first.page.cursor ?? '',
        filters: { excludeBackgroundRuns: true }
      })
    ).toThrow('different-query')
  } finally {
    await harness.close()
  }
})
