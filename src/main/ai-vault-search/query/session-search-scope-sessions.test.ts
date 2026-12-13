import { expect, it } from 'vitest'
import { addSyntheticSession, openSessionSearchHarness } from './session-search-engine-test-fixture'
import { sessionSearchPageKey } from './session-search-page-cursor'

// Chat 2 moved from A into B: its transcript still names A.
const MOVED = [{ agent: 'claude', sessionId: '2', cwd: '/code/b' }]

it('files a moved chat under its new folder for scopes and path:', async () => {
  const index = await openSessionSearchHarness('ss-scope-sessions')
  try {
    addSyntheticSession(index.db, { id: 1, cwd: '/code/b', text: 'deploy plan' })
    addSyntheticSession(index.db, { id: 2, cwd: '/code/a', text: 'deploy plan' })
    addSyntheticSession(index.db, { id: 3, cwd: '/code/a', text: 'deploy plan' })
    // Same id under another agent: it did not move, so it stays in A.
    addSyntheticSession(index.db, { id: 4, cwd: '/code/a', text: 'deploy plan', agent: 'codex' })
    index.db.prepare("UPDATE sessions SET session_id = '2' WHERE id = 4").run()
    const ids = (query: string, filters: object): string[] =>
      index.engine
        .search({ query, filters })
        .hits.map((hit) => `${hit.agent}:${hit.sessionId}`)
        .sort()

    expect(ids('deploy', { scopePaths: ['/code/b'] })).toEqual(['claude:1'])
    expect(ids('deploy', { scopePaths: ['/code/b'], movedSessions: MOVED })).toEqual([
      'claude:1',
      'claude:2'
    ])
    // The project it left no longer lists it.
    expect(ids('deploy', { scopePaths: ['/code/a'], movedSessions: MOVED })).toEqual([
      'claude:3',
      'codex:2'
    ])
    // Folder operators follow the move too, with or without a scope.
    expect(ids('deploy path:/code/b', { movedSessions: MOVED })).toEqual(['claude:1', 'claude:2'])
    expect(ids('deploy path:/code/a', { movedSessions: MOVED })).toEqual(['claude:3', 'codex:2'])
    // A scope with no keyable folder finds nothing, moved chats included.
    expect(ids('deploy', { scopePaths: [''], movedSessions: MOVED })).toEqual([])
  } finally {
    await index.close()
  }
})

it('pages a search with other moved chats as a different query', () => {
  const page = (cwd: string) =>
    sessionSearchPageKey({
      query: 'deploy',
      filters: {
        scopePaths: ['/code/b'],
        movedSessions: [{ agent: 'claude', sessionId: '2', cwd }]
      }
    })
  expect(page('/code/b')).not.toBe(page('/code/c'))
})
