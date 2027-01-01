import '../worker/session-search-worker.test-fixture'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isolatedScanRoots } from '../../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { runSessionSearchPass } from '../indexing/session-search-pass'
import { sessionSearchReadDecision } from '../indexing/session-search-read-decision'
import { SessionSearchWorkerStore } from '../worker/session-search-worker-store'
import {
  CJK_SCHEDULE_PENDING_SQL,
  openSessionSearchDatabase,
  SESSION_SEARCH_SCHEMA_VERSION
} from './session-search-schema'
import { createScannerSearchStore } from './session-search-scanner-store'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resetTranscriptConsumersForTests } from '../../ai-vault/transcripts/session-transcript-consumers'
import '../../sqlite/sync-database'
import type SyncDatabase from '../../sqlite/sync-database'
import { registerSessionSearchIndexConsumer } from '../indexing/session-search-index-consumer'
import './session-search-file-cursor'
import './session-search-index-writer'
import './session-search-retention-delete'
import {
  openSessionSearchIndexFile,
  replayTranscriptRead,
  syntheticCandidate,
  syntheticSession,
  userMessages,
  type SessionSearchIndexFile
} from './session-search-index-test-fixture'
import { SessionSearchStore } from './session-search-store'

// Read through a second connection to verify only committed transactions become visible.

let index: SessionSearchIndexFile
let store: SessionSearchStore
let errors: unknown[]

beforeEach(async () => {
  index = await openSessionSearchIndexFile('ss-file-write')
  errors = []
  store = new SessionSearchStore(index.path, (error) => errors.push(error))
  registerSessionSearchIndexConsumer(store)
})

afterEach(async () => {
  vi.restoreAllMocks()
  resetTranscriptConsumersForTests()
  store.close()
  await index.close()
})

function matches(db: SyncDatabase, table: string, term: string): number {
  return (
    db
      .prepare(
        `SELECT count(*) AS n FROM ${table} JOIN messages m ON m.id = ${table}.rowid
         JOIN sessions s ON s.id = m.session_row_id WHERE ${table} MATCH ?`
      )
      .get(term) as { n: number }
  ).n
}

function counts(db: SyncDatabase): Record<string, number> {
  const one = (sql: string): number => (db.prepare(sql).get() as { n: number }).n
  return {
    sessions: one('SELECT count(*) AS n FROM sessions'),
    messages: one('SELECT count(*) AS n FROM messages'),
    files: one('SELECT count(*) AS n FROM files'),
    full: one('SELECT count(*) AS n FROM messages_fts')
  }
}

it('shows a reader on another handle one generation or the other, never a mixture', async () => {
  replayTranscriptRead({
    messages: userMessages('firstgeneration', 3),
    outcome: { byteOffset: 40 }
  })
  expect(counts(index.db).messages).toBe(3)

  const write = store.beginWrite(syntheticCandidate(), 'replace', 0)!
  for (const message of userMessages('secondgeneration', 7)) {
    write.add(message)
    expect(counts(index.db).messages).toBe(3)
    expect(matches(index.db, 'messages_fts', 'secondgeneration')).toBe(0)
  }
  expect(
    write.commit({
      session: syntheticSession(),
      byteOffset: 900,
      incomplete: false
    })
  ).toBe(true)

  expect(matches(index.db, 'messages_fts', 'firstgeneration')).toBe(0)
  expect(matches(index.db, 'messages_fts', 'secondgeneration')).toBe(7)
  // Replaced messages become unreachable at commit and are reclaimed asynchronously.
  expect(counts(index.db).messages).toBe(10)
  await vi.waitFor(() => {
    expect(counts(index.db).messages).toBe(7)
  })
})

it('fences a first-ever read whose file was removed before it committed', () => {
  const candidate = syntheticCandidate({ path: '/never-indexed.jsonl' })
  const write = store.beginWrite(candidate, 'replace', 0)!
  for (const message of userMessages('removedbeforefirstcommit', 3)) {
    write.add(message)
  }
  store.removeFile('/never-indexed.jsonl')

  expect(write.commit({ session: syntheticSession(), byteOffset: 300, incomplete: false })).toBe(
    false
  )
  expect(counts(index.db)).toMatchObject({ sessions: 0, messages: 0, files: 0, full: 0 })
})

it('keeps the complete old session through a cancelled CJK backfill and publishes the rebuilt search atomically', () => {
  replayTranscriptRead({ messages: userMessages('tailmarker', 1) })
  store.close()
  const session = index.db.prepare('SELECT id FROM sessions').get()?.id
  if (typeof session !== 'number') {
    throw new Error('missing legacy session')
  }
  const legacy = index.db
    .prepare("INSERT INTO messages(session_row_id, role) VALUES (?, 'user')")
    .run(session).lastInsertRowid
  index.db
    .prepare(
      "INSERT INTO messages_fts(rowid,user_text,assistant_text,tool_text,identifiers) VALUES (?, ?, '', '', '')"
    )
    .run(legacy, 'カ\u3099ラス')
  store = new SessionSearchStore(index.path, (error) => errors.push(error), undefined, {
    commitChars: 8
  })
  const begin = () =>
    store.beginWrite(syntheticCandidate(), 'replace', 0, () => ({
      sessionId: 'fixture',
      cwd: null,
      title: 'fixture',
      createdAt: null,
      updatedAt: null
    }))!
  const first = begin()
  first.add({ role: 'user', text: 'provisional', timestamp: null })
  expect(matches(index.db, 'messages_fts', 'tailmarker')).toBe(1)
  expect(matches(index.db, 'messages_fts', 'provisional')).toBe(0)
  first.discard()
  expect(matches(index.db, 'messages_fts', 'tailmarker')).toBe(1)
  const cancelled = begin()
  cancelled.add({ role: 'user', text: 'aborted slice', timestamp: null })
  expect(
    cancelled.commit({
      session: syntheticSession(),
      byteOffset: 20,
      incomplete: false,
      cancelled: true
    })
  ).toBe(false)
  expect(matches(index.db, 'messages_fts', 'tailmarker')).toBe(1)
  const next = begin()
  for (const text of [
    `${'甲'.repeat(7997)}カ\u3099ラス`,
    `${'a'.repeat(8000)}react浙小智`,
    `${'a'.repeat(7999)}𐐀react浙水`,
    'tailmarker'
  ]) {
    next.add({ role: 'user', text, timestamp: null })
  }
  expect(matches(index.db, 'messages_fts', 'ガラ')).toBe(0)
  expect(next.commit({ session: syntheticSession(), byteOffset: 4096, incomplete: false })).toBe(
    true
  )
  expect(matches(index.db, 'messages_fts', 'tailmarker')).toBe(1)
  expect(matches(index.db, 'messages_fts', 'ガラ')).toBe(1)
  expect(matches(index.db, 'messages_fts', 'identifiers: "react" + "浙"*')).toBe(0)
  expect(index.db.prepare('SELECT id FROM cjk_rebuild_sessions').all()).toEqual([])
  expect(errors).toEqual([])
})

it('keeps a large legacy repair off the direct scanner and preserves old results on cancellation', async () => {
  replayTranscriptRead({ messages: userMessages('archivetail', 1) })
  store.close()
  const legacyWrite = () =>
    index.db.exec(`INSERT INTO messages(session_row_id,role) SELECT id,'user' FROM sessions;
    INSERT INTO messages_fts(rowid,user_text,assistant_text,tool_text,identifiers)
      VALUES(last_insert_rowid(),'甲浙小智','','','');`)
  const writer = createScannerSearchStore({
    databasePath: index.path,
    onError: (error) => errors.push(error),
    onInvalidated: () => {}
  })
  try {
    // Simulate an old writer between factory selection and first prepare.
    legacyWrite()
    await writer.prepare()
    const begin = () =>
      writer.beginWrite(
        syntheticCandidate(),
        'replace',
        0,
        () => ({
          sessionId: 'fixture',
          cwd: null,
          title: 'fixture',
          createdAt: null,
          updatedAt: null
        }),
        true
      )!
    for (const cancel of [true, false]) {
      const write = begin()
      for (const m of userMessages('unchanged '.repeat(700), 41)) {
        write.add(m)
        await write.drain?.()
      }
      await writer.flush()
      expect(matches(index.db, 'messages_fts', 'archivetail')).toBe(1)
      expect(matches(index.db, 'messages_fts', 'unchanged')).toBe(0)
      if (cancel) {
        write.discard()
      } else {
        write.add({ role: 'user', text: '甲浙小智', timestamp: null })
        expect(
          write.commit({ session: syntheticSession(), byteOffset: 4096, incomplete: false })
        ).toBe(true)
      }
      await writer.flush()
    }
    expect(matches(index.db, 'messages_fts', '浙小')).toBe(1)
    expect(matches(index.db, 'messages_fts', 'unchanged')).toBe(41)
    // The worker stays live across passes, including a second legacy append.
    const path = syntheticCandidate().file.path
    expect(writer.indexedFile(path, null)?.byteOffset).toBe(4096)
    legacyWrite()
    await writer.prepare()
    expect(writer.indexedFile(path, null)?.byteOffset).toBeNull()
    expect(index.db.prepare('SELECT id FROM cjk_unchecked_messages').all()).toEqual([])
    expect(errors).toEqual([])
  } finally {
    writer.close()
    await writer.retired()
  }
})

it('keeps committed rows readable if the repair worker cannot start and retries next pass', async () => {
  replayTranscriptRead({ messages: userMessages('retainedtail', 1) })
  store.close()
  const cursor = index.db.prepare('SELECT byte_offset FROM files').get()
  index.db.exec(`DELETE FROM meta WHERE key = 'cjk_search_files_version';
    DROP TRIGGER cjk_forget_session;
    DROP TABLE cjk_rebuild_sessions;
    INSERT INTO messages(session_row_id,role) SELECT id,'user' FROM sessions;
    INSERT INTO messages_fts(rowid,user_text,assistant_text,tool_text,identifiers)
      VALUES(last_insert_rowid(),'甲浙小智','','','');`)
  expect(index.db.prepare('SELECT byte_offset FROM files').get()).toEqual(cursor)
  const writer = createScannerSearchStore({
    databasePath: index.path,
    onError: (error) => errors.push(error),
    onInvalidated: () => {}
  })
  const unavailable = new Error('repair worker unavailable')
  const prepare = vi
    .spyOn(SessionSearchWorkerStore.prototype, 'prepare')
    .mockRejectedValueOnce(unavailable)
    .mockRejectedValueOnce(unavailable)
    .mockRejectedValueOnce(unavailable)
  try {
    const source = syntheticCandidate()
    await writer.prepare('initialize')
    for (const attempt of [() => writer.prepare(), () => writer.purgeOlderThan(null)]) {
      await expect(attempt()).rejects.toBe(unavailable)
      expect(writer.acceptingReads).toBe(false)
      expect(writer.beginWrite(source, 'replace', 0)).toBeNull()
      expect(matches(index.db, 'messages_fts', 'retainedtail')).toBe(1)
      expect(
        index.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='cjk_rebuild_sessions'").get()
      ).toBeUndefined()
    }
    expect(errors).toEqual([unavailable])
    await writer.prepare()
    expect(writer.indexedFile(source.file.path, null)?.byteOffset).toBeNull()
    expect(index.db.prepare('SELECT byte_offset FROM files').get()).toEqual(cursor)
    const retry = writer.beginWrite(source, 'replace', 0)
    expect(retry).not.toBeNull()
    retry?.discard()
    await writer.flush()
    expect(matches(index.db, 'messages_fts', 'retainedtail')).toBe(1)
  } finally {
    prepare.mockRestore()
    writer.close()
    await writer.retired()
  }
})

it('gives a held-out CJK transcript one fresh retry budget when first queued for repair', () => {
  replayTranscriptRead({ messages: userMessages('整理浙小智工作', 1) })
  const candidate = syntheticCandidate()
  const { path, mtimeMs } = candidate.file
  const fail = (file: string) => {
    for (let i = 0; i < 3; i++) {
      store.setFileState(file, 'failed', mtimeMs)
    }
  }
  const decision = () =>
    sessionSearchReadDecision({
      candidate,
      row: store.files().find((row) => row.path === path),
      cursor: store.indexedFile(path, null),
      cutoffMs: null
    })
  fail(path)
  fail('unrelated')
  expect(decision()).toBe('skip')
  index.db.exec("DELETE FROM meta WHERE key = 'cjk_search_files_version'")
  openSessionSearchDatabase(index.path).close()
  expect(store.indexedFile(path, null)?.byteOffset).toBeNull()
  expect(decision()).toBe('whole')
  expect(store.files().find((row) => row.path === 'unrelated')).toMatchObject({
    state: 'failed',
    failCount: 3,
    failedMtimeMs: mtimeMs
  })
  expect(index.db.prepare('SELECT byte_offset FROM files WHERE path = ?').get(path)).toEqual({
    byte_offset: 4096
  })

  fail(path)
  // Another discovery of the same queued session must not uncap retries.
  index.db.exec('INSERT INTO cjk_unchecked_messages SELECT id FROM messages')
  index.db.exec(CJK_SCHEDULE_PENDING_SQL)
  openSessionSearchDatabase(index.path).close()
  expect(decision()).toBe('skip')
  expect(errors).toEqual([])
})

it('fences an in-flight repair after a legacy writer advances the physical cursor', () => {
  replayTranscriptRead({ messages: userMessages('retainedtail', 1) })
  index.db.exec('INSERT INTO cjk_rebuild_sessions SELECT id FROM sessions')
  const candidate = syntheticCandidate()
  expect(store.indexedFile(candidate.file.path, null)?.byteOffset).toBeNull()
  expect(store.beginWrite(candidate, 'append', 4096)).toBeNull()
  const write = store.beginWrite(candidate, 'replace', 0)!
  write.add({ role: 'user', text: 'stale', timestamp: null })
  index.db.exec('UPDATE files SET byte_offset = 8192')
  expect(write.commit({ session: syntheticSession(), byteOffset: 4096, incomplete: false })).toBe(
    false
  )
  expect(matches(index.db, 'messages_fts', 'retainedtail')).toBe(1)
  expect(matches(index.db, 'messages_fts', 'stale')).toBe(0)
  expect(index.db.prepare('SELECT byte_offset FROM files').get()).toEqual({ byte_offset: 8192 })
})

it('purges expired rows on a scheduled sweep even when the repair worker stays offline', async () => {
  replayTranscriptRead({ messages: userMessages('expiredtail', 2) })
  store.close()
  index.db.exec("DELETE FROM meta WHERE key = 'cjk_search_files_version'")
  const writer = createScannerSearchStore({
    databasePath: index.path,
    onError: (error) => errors.push(error),
    onInvalidated: () => {}
  })
  const unavailable = new Error('repair worker unavailable')
  vi.spyOn(SessionSearchWorkerStore.prototype, 'prepare').mockRejectedValue(unavailable)
  const sweep = (signal?: AbortSignal) =>
    runSessionSearchPass({
      store: writer,
      roots: isolatedScanRoots(index.path),
      full: true,
      recentPerAgent: 1,
      listings: new SessionSearchDirectoryListings(),
      signal
    })
  try {
    const mtime = syntheticCandidate().file.mtimeMs
    const setVersion = index.db.prepare("UPDATE meta SET value=? WHERE key='schema_version'")
    setVersion.run(String(SESSION_SEARCH_SCHEMA_VERSION - 1))
    await expect(writer.prepare('initialize')).rejects.toBe(unavailable)
    setVersion.run(String(SESSION_SEARCH_SCHEMA_VERSION))
    await writer.prepare('initialize')
    writer.setRetentionCutoffMs(mtime)
    await expect(sweep()).rejects.toBe(unavailable)
    expect(matches(index.db, 'messages_fts', 'expiredtail')).toBe(2)
    writer.setRetentionCutoffMs(mtime + 1)
    index.db.exec("UPDATE meta SET value='future' WHERE key='schema_version'")
    await expect(sweep()).rejects.toBe(unavailable)
    expect(matches(index.db, 'messages_fts', 'expiredtail')).toBe(2)
    setVersion.run(String(SESSION_SEARCH_SCHEMA_VERSION))
    await expect(sweep(AbortSignal.abort())).rejects.toBe(unavailable)
    expect(matches(index.db, 'messages_fts', 'expiredtail')).toBe(2)
    await expect(sweep()).rejects.toBe(unavailable)
    expect(counts(index.db)).toEqual({ sessions: 0, messages: 0, files: 0, full: 0 })
    expect(
      index.db.prepare("SELECT 1 FROM meta WHERE key='cjk_search_files_version'").get()
    ).toBeUndefined()
    expect(errors).toEqual([unavailable])
  } finally {
    writer.close()
    await writer.retired()
  }
})

it('retires proven deletions during repair outages even with unlimited history', async () => {
  const roots = isolatedScanRoots(dirname(index.path))
  const folder = join(roots.claudeProjectsDir, 'project')
  const path = join(folder, 'source.jsonl')
  await mkdir(folder, { recursive: true })
  await writeFile(path, '{}\n')
  replayTranscriptRead({
    candidate: syntheticCandidate({ path }),
    messages: userMessages('cachedevidence', 1),
    outcome: { session: syntheticSession({ filePath: path }) }
  })
  store.close()
  index.db.exec("DELETE FROM meta WHERE key = 'cjk_search_files_version'")
  const writer = createScannerSearchStore({
    databasePath: index.path,
    onError: (error) => errors.push(error),
    onInvalidated: () => {}
  })
  const unavailable = new Error('repair worker unavailable')
  vi.spyOn(SessionSearchWorkerStore.prototype, 'prepare').mockRejectedValue(unavailable)
  const sweep = (signal?: AbortSignal) =>
    runSessionSearchPass({
      store: writer,
      roots,
      full: true,
      recentPerAgent: 1,
      listings: new SessionSearchDirectoryListings(),
      signal
    })
  try {
    await writer.prepare('initialize')
    await expect(sweep()).rejects.toBe(unavailable)
    expect(matches(index.db, 'messages_fts', 'cachedevidence')).toBe(1)
    await unlink(path)
    await expect(sweep(AbortSignal.abort())).rejects.toBe(unavailable)
    expect(matches(index.db, 'messages_fts', 'cachedevidence')).toBe(1)
    await expect(sweep()).rejects.toBe(unavailable)
    expect(counts(index.db)).toEqual({ sessions: 0, messages: 0, files: 0, full: 0 })
    expect(errors).toEqual([unavailable])
  } finally {
    writer.close()
    await writer.retired()
  }
})
