import { join } from 'node:path'
import { expect, it } from 'vitest'
import { resetTranscriptConsumersForTests } from '../../ai-vault/transcripts/session-transcript-consumers'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { SessionSearchEngine } from '../query/session-search-engine'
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
    harness.read((db) => {
      const rows = db
        .prepare(`SELECT m.id, m.message_anchor FROM messages m
        JOIN sessions s ON s.id=m.session_row_id ORDER BY m.id`)
        .all()
      return {
        ids: rows.map((row) => row.id),
        total: rows.length,
        anchored: rows.filter((row) => row.message_anchor !== null).length
      }
    })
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
      db.exec(`UPDATE messages SET message_anchor=NULL;
        UPDATE files SET mtime_ms=mtime_ms`)
    )
    store = new SessionSearchStore(harness.databasePath)
    registerSessionSearchIndexConsumer(store)
    const beforeRefresh = counts()
    await pass(() => true)
    const afterOneFile = counts()
    await pass()
    const refreshed = counts()
    return {
      initial: indexed.anchored,
      due: beforeRefresh.anchored,
      afterOneFile: afterOneFile.anchored,
      final: refreshed.anchored,
      total: refreshed.total,
      sameRows: JSON.stringify(indexed.ids) === JSON.stringify(refreshed.ids)
    }
  } finally {
    resetTranscriptConsumersForTests()
    store.close()
    await harness.cleanup()
  }
}

it('writes one anchor per message and refreshes one file per expired pass at N and 10N', async () => {
  expect(await measure(5)).toEqual({
    initial: 10,
    due: 0,
    afterOneFile: 2,
    final: 10,
    total: 10,
    sameRows: true
  })
  expect(await measure(50)).toEqual({
    initial: 100,
    due: 0,
    afterOneFile: 2,
    final: 100,
    total: 100,
    sameRows: true
  })
})

it('shows snippets while withholding anchors whose file stamp is invalid', async () => {
  const harness = await openSessionSearchIndexerHarness('search-anchor-hidden')
  const store = new SessionSearchStore(harness.databasePath)
  registerSessionSearchIndexConsumer(store)
  try {
    await writeClaudeTranscript(
      join(harness.claudeProjectDir, 'chat.jsonl'),
      ['Find this message'],
      'chat'
    )
    await runSessionSearchPass({
      store,
      roots: harness.roots,
      full: true,
      recentPerAgent: Number.POSITIVE_INFINITY,
      listings: new SessionSearchDirectoryListings()
    })
    const search = () =>
      harness.read((db) => new SessionSearchEngine(db).search({ query: 'Find this message' }).hits)
    const [published] = search()
    expect(published?.evidence?.messageAnchor).not.toBeUndefined()
    harness.write((db) => db.exec('UPDATE files SET mtime_ms=mtime_ms'))
    const [hidden] = search()
    expect(hidden?.evidence?.snippet).toEqual(published?.evidence?.snippet)
    expect(hidden?.evidence?.messageAnchor).toBeUndefined()
  } finally {
    resetTranscriptConsumersForTests()
    store.close()
    await harness.cleanup()
  }
})
