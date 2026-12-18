import { join } from 'node:path'
import { expect, it } from 'vitest'
import { writeAntigravityTranscript } from '../../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { registerSessionSearchIndexConsumer } from '../indexing/session-search-index-consumer'
import { openSessionSearchIndexerHarness } from '../indexing/session-search-indexer-test-fixture'
import { runSessionSearchPass } from '../indexing/session-search-pass'
import { SessionSearchStore } from './session-search-store'

// The title v1.4.308 indexed for this transcript.
const V1_4_308_TITLE =
  '<orca_context>mentioned /repo/auth.ts</orca_context> Investigate login timeout'

it('rereads an Antigravity search row indexed with its Orca context block once', async () => {
  const harness = await openSessionSearchIndexerHarness('orca-antigravity-context-repair')
  const home = join(harness.root, 'provider-home')
  const brain = join(home, '.gemini', 'antigravity-cli', 'brain')
  await writeAntigravityTranscript(brain, 'ag-1', [
    {
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      created_at: '2026-12-01T10:00:00.000Z',
      content:
        '<USER_REQUEST><orca_context>mentioned /repo/auth.ts</orca_context>\n\nInvestigate login timeout</USER_REQUEST>'
    },
    {
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-01T10:00:05.000Z',
      content: 'Checking auth timeout handling.'
    }
  ])
  const indexAndReadTitles = async () => {
    const store = new SessionSearchStore(harness.databasePath)
    const unregister = registerSessionSearchIndexConsumer(store)
    try {
      await runSessionSearchPass({
        store,
        roots: { ...harness.roots, antigravityAppHome: home, antigravityBrainDir: brain },
        full: true,
        recentPerAgent: 1,
        listings: new SessionSearchDirectoryListings()
      })
    } finally {
      unregister()
      store.close()
    }
    return harness.read((db) => db.prepare('SELECT title FROM sessions').all())
  }
  try {
    await indexAndReadTitles()
    harness.write((db) => {
      db.prepare('UPDATE sessions SET title = ?').run(V1_4_308_TITLE)
      db.prepare('DELETE FROM meta WHERE key = ?').run('antigravity_orca_context_files_version')
    })

    expect(await indexAndReadTitles()).toEqual([{ title: 'Investigate login timeout' }])
  } finally {
    await harness.cleanup()
  }
})
