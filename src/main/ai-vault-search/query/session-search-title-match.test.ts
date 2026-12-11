import { expect, it } from 'vitest'
import { addSyntheticSession, openSessionSearchHarness } from './session-search-engine-test-fixture'

it('finds sessions by title words at word starts and ranks them above message matches', async () => {
  const index = await openSessionSearchHarness('ss-title-match')
  try {
    addSyntheticSession(index.db, { id: 1, text: 'customer asks about the contract' })
    addSyntheticSession(index.db, { id: 2, text: 'security security security', rows: 3 })
    addSyntheticSession(index.db, { id: 3, text: 'unrelated' })
    const retitle = index.db.prepare('UPDATE sessions SET title = ? WHERE id = ?')
    retitle.run('Legal and Security review', 1)
    retitle.run('Email digest', 3)
    const ids = (query: string): string[] =>
      index.engine.search({ query }).hits.map((hit) => hit.sessionId)

    expect(ids('security')).toEqual(['1', '2'])
    // "ai" is inside "Email" but starts no word there.
    expect(ids('ai')).toEqual([])
  } finally {
    await index.close()
  }
})
