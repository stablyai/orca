import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { registerSessionSearchIndexConsumer } from '../indexing/session-search-index-consumer'
import { openSessionSearchIndexerHarness } from '../indexing/session-search-indexer-test-fixture'
import { runSessionSearchPass } from '../indexing/session-search-pass'
import { SessionSearchStore } from './session-search-store'

const SESSION_ID = '4bacae20-42e2-420c-9e44-af14ffc469f3'
// The title v1.4.279 indexed for this transcript.
const V1_4_279_TITLE =
  '<command-name>/goal</command-name> <command-message>goal</command-message> <command-args>ship...'

it('rereads a Claude search row titled with harness markup', async () => {
  const harness = await openSessionSearchIndexerHarness('orca-claude-harness-title-repair')
  const databasePath = join(harness.root, 'search.sqlite')
  await mkdir(harness.claudeProjectDir, { recursive: true })
  await writeFile(
    join(harness.claudeProjectDir, `${SESSION_ID}.jsonl`),
    `${JSON.stringify({
      type: 'user',
      sessionId: SESSION_ID,
      cwd: '/repo/app',
      timestamp: '2026-12-01T10:00:00.000Z',
      message: {
        role: 'user',
        content:
          '<command-name>/goal</command-name>\n<command-message>goal</command-message>\n<command-args>ship the fix</command-args>'
      }
    })}\n`
  )
  const indexAndReadTitles = async () => {
    const store = new SessionSearchStore(databasePath)
    const unregister = registerSessionSearchIndexConsumer(store)
    try {
      await runSessionSearchPass({
        store,
        roots: harness.roots,
        full: true,
        recentPerAgent: 1,
        listings: new SessionSearchDirectoryListings()
      })
    } finally {
      unregister()
      store.close()
    }
    const db = new SyncDatabase(databasePath)
    try {
      return db.prepare('SELECT title FROM sessions').all()
    } finally {
      db.close()
    }
  }
  const repairedTitles = [{ title: '/goal ship the fix' }]
  try {
    expect(await indexAndReadTitles()).toEqual(repairedTitles)
    const db = new SyncDatabase(databasePath)
    db.prepare('UPDATE sessions SET title = ?').run(V1_4_279_TITLE)
    db.prepare('DELETE FROM meta WHERE key = ?').run('claude_harness_title_files_version')
    db.close()

    expect(await indexAndReadTitles()).toEqual(repairedTitles)
  } finally {
    await harness.cleanup()
  }
})
