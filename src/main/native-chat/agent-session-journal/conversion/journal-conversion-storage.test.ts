import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type * as FsPromises from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { journalDatabasePath } from '../database/journal-host-database'
import { measureJournalConversionStorage } from './journal-conversion-storage'
import { olderOrcaChat } from '../legacy-retirement/journal-legacy-retirement.test-fixture'
import { journalLegacyCopySourceKey } from '../database/journal-legacy-source'
import { ensureJournalOutcomeTables } from '../outcomes/journal-outcome-format'

const statfs = vi.hoisted(() => vi.fn())
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof FsPromises>()),
  statfs
}))

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

it('counts only blocks this user may write, and reads no chat below the floor', async () => {
  const unread = new Database(':memory:')
  statfs.mockResolvedValue({ bsize: 4096, blocks: 1000, bfree: 300, bavail: 100 })
  await expect(
    measureJournalConversionStorage('/data/journal', undefined, unread, 'chat')
  ).resolves.toEqual({
    freeBytes: 100 * 4096,
    totalBytes: 1000 * 4096,
    remainingBytes: 0
  })
  // The folder is measured, so a missing original still measures its volume and converts nothing.
  expect(statfs).toHaveBeenLastCalledWith('/data')
  // 5% free is the floor: the chat defers whatever its size, so its rows (no table here) aren't read.
  statfs.mockResolvedValue({ bsize: 4096, blocks: 1000, bfree: 300, bavail: 49 })
  await expect(
    measureJournalConversionStorage('/journal', unread, unread, 'chat')
  ).resolves.toEqual({
    freeBytes: 49 * 4096,
    totalBytes: 1000 * 4096
  })
  statfs.mockRejectedValue(new Error('EIO'))
  await expect(measureJournalConversionStorage('/journal', unread, unread, 'chat')).resolves.toBe(
    null
  )
  unread.close()
})

it('estimates one chat from its own bytes, so other chats and newer store chats change nothing', async () => {
  statfs.mockResolvedValue({ bsize: 4096, blocks: 1000, bfree: 300, bavail: 100 })
  const root = mkdtempSync(join(tmpdir(), 'orca-conversion-storage-'))
  roots.push(root)
  const filename = journalDatabasePath(root)
  olderOrcaChat(filename, 'unopened')
  olderOrcaChat(filename, 'other')
  const legacy = new Database(filename)
  // Multi-byte text: three bytes per CJK character, four per emoji.
  legacy
    .prepare('INSERT INTO journal_rows(session_id,epoch,seq,ts,row_json) VALUES(?,?,?,?,?)')
    .run('unopened', 'epoch', 9999, 0, JSON.stringify({ text: '漢字🙂'.repeat(1000) }))
  // History kept in the chat's outcome generation restores too, so it counts.
  ensureJournalOutcomeTables(legacy)
  legacy.prepare("INSERT INTO journal_outcome_generations VALUES(7,'unopened','epoch')").run()
  legacy.prepare("INSERT INTO journal_outcome_epochs VALUES('unopened','epoch',7,1,5,0)").run()
  const outcome = JSON.stringify({ text: '🙂'.repeat(500) })
  const insert = legacy.prepare("INSERT INTO journal_outcomes VALUES(7,?,'items','k',1,'a',?,0)")
  // Only the newest revision up to the chat's recorded position restores, so only it counts.
  insert.run(1, 'x'.repeat(100_000))
  insert.run(2, outcome)
  insert.run(9, 'x'.repeat(100_000))
  // Queued messages convert with the chat, so their bodies count.
  const queued = JSON.stringify({
    kind: 'message',
    blocks: [{ type: 'text', text: '漢'.repeat(300) }]
  })
  legacy
    .prepare(
      `INSERT INTO queued_messages
      (session_id,message_id,position,body_json,fingerprint,created_at,host_instance,state)
      VALUES('unopened','q1',1,?,'f',1,'h','waiting')`
    )
    .run(queued)
  const other = JSON.stringify({ text: 'second key' })
  legacy.prepare("INSERT INTO journal_outcomes VALUES(7,3,'items','k2',1,'b',?,0)").run(other)
  const bytes =
    Buffer.byteLength(outcome) +
    Buffer.byteLength(queued) +
    Buffer.byteLength(other) +
    legacy
      .prepare('SELECT row_json FROM journal_rows WHERE session_id=?')
      .all('unopened')
      .reduce((sum, row) => sum + Buffer.byteLength(String(row.row_json)), 0)
  legacy.close()
  const source = new Database(filename, { readonly: true })
  const store = new Database(':memory:')
  store.exec('CREATE TABLE agent_session_store_meta(key TEXT PRIMARY KEY, value TEXT)')
  const before = await measureJournalConversionStorage(filename, source, store, 'unopened')
  store.exec('CREATE TABLE chats(id TEXT, body TEXT)')
  store.prepare('INSERT INTO chats VALUES(?,?)').run('newer', 'x'.repeat(1_000_000))
  store
    .prepare('INSERT INTO agent_session_store_meta VALUES(?,?)')
    .run(journalLegacyCopySourceKey('copy'), 'unopened')
  const after = await measureJournalConversionStorage(filename, source, store, 'unopened')
  const copy = await measureJournalConversionStorage(filename, source, store, 'copy')
  expect(before?.remainingBytes).toBe(bytes)
  expect(after).toEqual(before)
  // A copy converts from its original chat, so it needs the original's bytes.
  expect(copy).toEqual(before)
  // Sized once: unchanged since, the size stands and nothing is read; a commit makes it stale.
  const again = await measureJournalConversionStorage(
    filename,
    source,
    store,
    'unopened',
    before?.sizedAt
  )
  expect(again).toEqual({
    freeBytes: 100 * 4096,
    totalBytes: 1000 * 4096,
    sizedAt: before?.sizedAt
  })
  olderOrcaChat(filename, 'later')
  const changed = await measureJournalConversionStorage(
    filename,
    source,
    store,
    'unopened',
    before?.sizedAt
  )
  expect(changed?.remainingBytes).toBe(bytes)
  expect(changed?.sizedAt).not.toBe(before?.sizedAt)
  source.close()
  store.close()
})
