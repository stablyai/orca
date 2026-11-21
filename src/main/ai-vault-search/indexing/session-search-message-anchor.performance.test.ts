import { join } from 'node:path'
import { expect, it } from 'vitest'
import { resetTranscriptConsumersForTests } from '../../ai-vault/transcripts/session-transcript-consumers'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { SessionSearchStore } from '../storage/session-search-store'
import { registerSessionSearchIndexConsumer } from './session-search-index-consumer'
import {
  openSessionSearchIndexerHarness,
  writeClaudeTranscript
} from './session-search-indexer-test-fixture'
import { runSessionSearchPass } from './session-search-pass'

async function measure(size: number) {
  const harness = await openSessionSearchIndexerHarness('search-anchor-refresh')
  let store = new SessionSearchStore(harness.databasePath)
  registerSessionSearchIndexConsumer(store)
  const pass = (overdue?: () => boolean) =>
    runSessionSearchPass({
      store,
      roots: harness.roots,
      full: true,
      recentPerAgent: Number.POSITIVE_INFINITY,
      listings: new SessionSearchDirectoryListings(),
      ...(overdue ? { readDeadline: () => overdue } : {})
    })
  const counts = () =>
    harness.read((db) =>
      db.prepare('SELECT count(*) AS total, count(message_anchor) AS anchored FROM messages').get()
    )
  try {
    await Promise.all(
      Array.from({ length: size }, (_, index) => {
        const session = `chat-${index}`
        return writeClaudeTranscript(
          join(harness.claudeProjectDir, `${session}.jsonl`),
          ['Find this message'],
          session
        )
      })
    )
    await pass()
    const indexed = counts()
    resetTranscriptConsumersForTests()
    store.close()
    harness.write((db) =>
      db.exec(`ALTER TABLE messages DROP COLUMN message_anchor;
      DELETE FROM meta WHERE key='native_chat_find_files_version'`)
    )
    store = new SessionSearchStore(harness.databasePath)
    registerSessionSearchIndexConsumer(store)
    const beforeRefresh = counts()
    await pass(() => true)
    const afterOneFile = counts()
    await pass()
    return { indexed, beforeRefresh, afterOneFile, refreshed: counts() }
  } finally {
    resetTranscriptConsumersForTests()
    store.close()
    await harness.cleanup()
  }
}

it('writes one anchor per message and refreshes one file per expired pass at N and 10N', async () => {
  expect(await measure(5)).toEqual({
    indexed: { total: 10, anchored: 10 },
    beforeRefresh: { total: 10, anchored: 0 },
    afterOneFile: { total: 10, anchored: 2 },
    refreshed: { total: 10, anchored: 10 }
  })
  expect(await measure(50)).toEqual({
    indexed: { total: 100, anchored: 100 },
    beforeRefresh: { total: 100, anchored: 0 },
    afterOneFile: { total: 100, anchored: 2 },
    refreshed: { total: 100, anchored: 100 }
  })
})
