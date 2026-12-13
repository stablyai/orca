import { expect, it } from 'vitest'
import { addSyntheticSession, openSessionSearchHarness } from './session-search-engine-test-fixture'
import { sessionSearchPageKey } from './session-search-page-cursor'

it('finds a session asked for by id in a scope its folder is outside of', async () => {
  const index = await openSessionSearchHarness('ss-scope-sessions')
  try {
    addSyntheticSession(index.db, { id: 1, cwd: '/code/b', text: 'deploy plan' })
    // A chat moved from A into B: its transcript still names A.
    addSyntheticSession(index.db, { id: 2, cwd: '/code/a', text: 'deploy plan' })
    addSyntheticSession(index.db, { id: 3, cwd: '/code/a', text: 'deploy plan' })
    // Same id under another agent: asked for as claude, so it stays out.
    addSyntheticSession(index.db, { id: 4, cwd: '/code/a', text: 'deploy plan', agent: 'codex' })
    index.db.prepare("UPDATE sessions SET session_id = '2' WHERE id = 4").run()
    const ids = (filters: object): string[] =>
      index.engine
        .search({ query: 'deploy', filters })
        .hits.map((hit) => `${hit.agent}:${hit.sessionId}`)
        .sort()

    expect(ids({ scopePaths: ['/code/b'] })).toEqual(['claude:1'])
    expect(
      ids({ scopePaths: ['/code/b'], scopeSessions: [{ agent: 'claude', sessionId: '2' }] })
    ).toEqual(['claude:1', 'claude:2'])
    // A scope with no keyable folder still lists the sessions asked for, and only those.
    expect(ids({ scopePaths: [''], scopeSessions: [{ agent: 'claude', sessionId: '2' }] })).toEqual(
      ['claude:2']
    )
  } finally {
    await index.close()
  }
})

it('pages a scope with other moved sessions as a different query', () => {
  const page = (sessionId: string) =>
    sessionSearchPageKey({
      query: 'deploy',
      filters: { scopePaths: ['/code/b'], scopeSessions: [{ agent: 'claude', sessionId }] }
    })
  expect(page('2')).not.toBe(page('3'))
})
