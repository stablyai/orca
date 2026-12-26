import { expect, it } from 'vitest'
import {
  openSessionSearchIndexFile,
  syntheticCandidate,
  syntheticSession
} from '../storage/session-search-index-test-fixture'
import { SessionSearchStore } from '../storage/session-search-store'
import { SessionSearchEngine } from './session-search-engine'
import { sessionSearchPageKey } from './session-search-page-cursor'

// Chat 2 moved from A into B: its transcript still names A.
const MOVED = [{ agent: 'claude', sessionId: '2', cwd: '/code/b' }]

it('files a moved chat under its new folder for scopes and path:', async () => {
  const index = await openSessionSearchIndexFile('ss-scope-sessions')
  const store = new SessionSearchStore(index.path, (error) => {
    throw error
  })
  const engine = new SessionSearchEngine(index.db)
  try {
    // The last one has chat 2's id under another agent: it did not move, so it stays in A.
    const sessions = [
      { path: '/synthetic/1.jsonl', sessionId: '1', cwd: '/code/b', agent: 'claude' },
      { path: '/synthetic/2.jsonl', sessionId: '2', cwd: '/code/a', agent: 'claude' },
      { path: '/synthetic/3.jsonl', sessionId: '3', cwd: '/code/a', agent: 'claude' },
      { path: '/synthetic/4.jsonl', sessionId: '2', cwd: '/code/a', agent: 'codex' }
    ] as const
    for (const { path, sessionId, cwd, agent } of sessions) {
      const write = store.beginWrite({ ...syntheticCandidate({ path }), agent }, 'replace', 0)
      write?.add({ role: 'user', text: 'deploy plan', timestamp: '2026-09-01T00:00:00.000Z' })
      const session = syntheticSession({ agent, sessionId, cwd, filePath: path })
      expect(write?.commit({ session, byteOffset: 50, incomplete: false })).toBe(true)
    }
    const ids = (query: string, filters: object): string[] =>
      engine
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
    store.close()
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
