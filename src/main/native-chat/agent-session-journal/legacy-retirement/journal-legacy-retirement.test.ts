import { existsSync, statSync, utimesSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { journalDomainImportState } from '../history-import/journal-domain-import-rows'
import { initializeJournalDomainDatabase } from '../database/journal-domain-database'
import {
  companions,
  fakeLease,
  olderOrcaChat,
  profile,
  queue
} from './journal-legacy-retirement.test-fixture'
import { readLegacyProofSessions } from './journal-legacy-content-proof'
import * as held from './journal-legacy-retirement-held'

function rename(filename: string, sessionId: string, name: string) {
  const db = new Database(filename)
  db.prepare(
    `UPDATE agent_session_records SET record_json=json_set(record_json,
    '$.conversationName',?,'$.conversationNameSource','user') WHERE session_id=?`
  ).run(name, sessionId)
  db.close()
}

/** Every original version kept here for a chat, oldest key first. */
const originals = (db: Database.Database, sessionId: string) =>
  db
    .prepare('SELECT value FROM agent_session_store_meta WHERE key LIKE ? ORDER BY key')
    .all(`journal.legacy-original:${sessionId}:%`)
    .map((row) => JSON.parse(String(row.value)))

const original = (db: Database.Database, sessionId: string) => originals(db, sessionId)[0] ?? null

function tabsAndRecords(db: Database.Database) {
  return {
    tabs: db
      .prepare('SELECT tab_id,session_id,position FROM agent_session_tabs ORDER BY tab_id')
      .all(),
    records: db.prepare('SELECT session_id FROM agent_session_records ORDER BY session_id').all()
  }
}

it('retires the converted original and preserves the converted chats on a later launch', async () => {
  const { root, filename, db, launch, errors } = await profile()
  expect(journalDomainImportState(db, 'unopened').state).toBe('converting')

  await launch().run()

  expect(errors).toEqual([])
  expect(existsSync(filename)).toBe(false)
  expect(journalDomainImportState(db, 'unopened').state).toBe('ready')
  expect(
    db.prepare('SELECT COUNT(*) AS n FROM journal_items WHERE session_id=?').get('unopened')!.n
  ).toBeGreaterThan(0)
  const before = tabsAndRecords(db)
  // The next launch's older-Orca pass sees no original: no rescan, no tab or record change.
  await initializeJournalDomainDatabase(root)
  expect(tabsAndRecords(db)).toEqual(before)
})

it('keeps the original whenever the store cannot prove it holds all of it', async () => {
  // The version that copied the profile keeps it until an update.
  const same = await profile({ copiedBy: '1.0.1' })
  await same.launch('1.0.1').run()
  expect(companions(same.filename)).toContain(same.filename)

  // So does an older version, after a downgrade.
  const older = await profile()
  await older.launch('0.9.0').run()
  expect(companions(older.filename)).toContain(older.filename)

  // A launch that doesn't own the profile never deletes.
  const foreign = await profile()
  await foreign.launch('1.0.1', false).run()
  expect(companions(foreign.filename)).toContain(foreign.filename)

  // Content the proof can't account for is refused, and the refusal is not re-proven.
  // The smallest possible key is still read: an empty session id sorts before every other.
  const orphan = await profile({
    seed: (legacy) =>
      legacy.exec("INSERT INTO journal_rows VALUES('','',1,1,'unaccounted user text')")
  })
  await orphan.launch().run()
  expect(companions(orphan.filename)).toContain(orphan.filename)
  expect(
    JSON.parse(
      String(
        orphan.db
          .prepare(
            "SELECT value FROM agent_session_store_meta WHERE key='journal.legacy-retirement.v2'"
          )
          .get()!.value
      )
    )
  ).toMatchObject({ phase: 'refused', reason: 'source-orphan' })

  // History an older Orca added to a converted chat without a record (as every chat in a journal
  // from before records is): no pass absorbs it.
  const unrecorded = await profile()
  await unrecorded.convert('unopened')
  const legacy = new Database(unrecorded.filename)
  legacy.exec(`DELETE FROM agent_session_records WHERE session_id='unopened';
    INSERT INTO journal_rows SELECT session_id,epoch,seq+1,ts,row_json FROM journal_rows
      WHERE session_id='unopened' ORDER BY seq DESC LIMIT 1`)
  legacy.close()
  await initializeJournalDomainDatabase(unrecorded.root)
  await unrecorded.launch().run()
  expect(companions(unrecorded.filename)).toContain(unrecorded.filename)
  expect(unrecorded.errors.at(-1)).toMatchObject({ reason: 'source-history' })
})

it('after a downgrade to an older Orca, the re-upgrade takes its new chat and then retires that journal too', async () => {
  const { root, filename, db, launch } = await profile()
  await launch().run()
  expect(existsSync(filename)).toBe(false)
  const before = tabsAndRecords(db).records.length

  // The older Orca finds no journal, starts a new one and saves one chat in it.
  olderOrcaChat(filename, 'made-after-downgrade')
  await initializeJournalDomainDatabase(root)
  expect(tabsAndRecords(db).records.length).toBe(before + 1)

  // Once the reconcile took that chat, the store holds everything the new journal has.
  await launch('1.0.2').run()
  expect(existsSync(filename)).toBe(false)
  expect(journalDomainImportState(db, 'made-after-downgrade').state).toBe('ready')
})

it('keeps the original version of what both sides changed, then retires, with no file times', async () => {
  // An older Orca renamed a chat after the copy, with no new turn, and then the profile was
  // restored with the journal written first: no file time can say which side is newer.
  const renamed = await profile()
  const before = statSync(renamed.filename)
  rename(renamed.filename, 'unopened', 'Renamed in the older Orca')
  utimesSync(renamed.filename, before.atime, before.mtime)
  await initializeJournalDomainDatabase(renamed.root)
  await renamed.launch().run()
  expect(renamed.errors).toEqual([])
  expect(existsSync(renamed.filename)).toBe(false)
  expect(original(renamed.db, 'unopened').record).toContain('Renamed in the older Orca')

  // Text an older Orca queued after the copy, on a converted chat this store doesn't hold.
  const queued = await profile()
  await queued.convert('unopened')
  queue(queued.filename, 'unopened', 'queued in the older Orca')
  await initializeJournalDomainDatabase(queued.root)
  await queued.launch().run()
  expect(existsSync(queued.filename)).toBe(false)
  expect(JSON.stringify(original(queued.db, 'unopened').queued)).toContain(
    'queued in the older Orca'
  )

  // Text an older Orca queued in a chat deleted here moves no revision; it is kept all the same.
  const deletedQueued = await profile()
  await deletedQueued.convert('unopened')
  await initializeJournalDomainDatabase(deletedQueued.root)
  deletedQueued.db.exec("DELETE FROM agent_session_records WHERE session_id='unopened'")
  deletedQueued.db.exec("DELETE FROM journal_chat_state WHERE session_id='unopened'")
  queue(deletedQueued.filename, 'unopened', 'queued after the chat was deleted here')
  rename(deletedQueued.filename, 'unopened', 'Renamed after the chat was deleted here')
  await initializeJournalDomainDatabase(deletedQueued.root)
  await deletedQueued.launch().run()
  expect(existsSync(deletedQueued.filename)).toBe(false)
  expect(JSON.stringify(original(deletedQueued.db, 'unopened').queued)).toContain(
    'queued after the chat was deleted here'
  )
  expect(original(deletedQueued.db, 'unopened').record).toContain(
    'Renamed after the chat was deleted here'
  )

  // An older Orca rewrites lease bookkeeping in every record each launch; until the original goes,
  // that keeps no further copy of a chat deleted here.
  const churn = await profile()
  churn.db.exec("DELETE FROM agent_session_records WHERE session_id='unopened'")
  churn.db.exec("DELETE FROM journal_chat_state WHERE session_id='unopened'")
  const tables = new Set(['agent_session_records', 'queued_messages', 'journal_outcome_epochs'])
  const kept = readLegacyProofSessions(churn.source(), churn.db, tables, null)[0]!.original!
  const legacyChurn = new Database(churn.filename)
  legacyChurn.exec(`UPDATE agent_session_records
    SET record_json=json_set(record_json,'$.lease.lastRenewedAt',2000)`)
  legacyChurn.close()
  await churn.readers.recycleSourceReaders()
  const after = readLegacyProofSessions(churn.source(), churn.db, tables, null)[0]!.original!
  expect(after.value).not.toBe(kept.value)
  expect(after.identity).toBe(kept.identity)

  // Text an older Orca queued in a converted chat it no longer records stays in the original.
  const unrecordedQueued = await profile()
  await unrecordedQueued.convert('unopened')
  const legacy = new Database(unrecordedQueued.filename)
  legacy.exec("DELETE FROM agent_session_records WHERE session_id='unopened'")
  legacy.close()
  queue(unrecordedQueued.filename, 'unopened', 'queued in an unrecorded chat')
  await initializeJournalDomainDatabase(unrecordedQueued.root)
  await unrecordedQueued.launch().run()
  expect(companions(unrecordedQueued.filename)).toContain(unrecordedQueued.filename)
  expect(
    unrecordedQueued
      .source()
      .prepare("SELECT body_json FROM queued_messages WHERE session_id='unopened'")
      .get()?.body_json
  ).toContain('queued in an unrecorded chat')

  // A later retirement of a restored original keeps its own version beside the first one.
  olderOrcaChat(queued.filename, 'unopened')
  queue(queued.filename, 'unopened', 'queued in a restored original')
  await initializeJournalDomainDatabase(queued.root)
  await queued.launch('1.0.2').run()
  expect(existsSync(queued.filename)).toBe(false)
  expect(JSON.stringify(originals(queued.db, 'unopened').map((kept) => kept.queued))).toMatch(
    /queued in the older Orca.*queued in a restored original|queued in a restored original.*queued in the older Orca/
  )

  // Where both sides already agree, nothing extra is kept.
  const same = await profile()
  await same.launch().run()
  expect(existsSync(same.filename)).toBe(false)
  expect(original(same.db, 'unopened')).toBeNull()
})

it('weighs drafts and queued text from content, keeping only what only the original holds', async () => {
  // Text waiting in a chat not converted yet converts with it, so it doesn't block retirement.
  const unopened = await profile()
  queue(unopened.filename, 'unopened', 'queued before the copy')
  await initializeJournalDomainDatabase(unopened.root)
  await unopened.launch().run()
  expect(existsSync(unopened.filename)).toBe(false)

  // A draft (record, no history) an older Orca renamed after the copy is kept the same way.
  const draft = await profile({
    seed: (legacy) =>
      legacy
        .prepare('INSERT INTO agent_session_records VALUES(?,?)')
        .run('draft', JSON.stringify({ sessionId: 'draft', lease: { sessionId: 'draft' } }))
  })
  rename(draft.filename, 'draft', 'Draft renamed in the older Orca')
  await initializeJournalDomainDatabase(draft.root)
  await draft.launch().run()
  expect(existsSync(draft.filename)).toBe(false)
  expect(original(draft.db, 'draft').record).toContain('Draft renamed in the older Orca')
})

it('resumes the proof where an earlier launch stopped, not from the first chat', async () => {
  // More drafts than 16 proof pages hold, so the first launch saves progress before it stops.
  const many = await profile({
    seed: (legacy) => {
      const insert = legacy.prepare('INSERT INTO agent_session_records VALUES(?,?)')
      for (let draft = 0; draft < 600; draft++) {
        const id = `draft-${String(draft).padStart(3, '0')}`
        insert.run(id, JSON.stringify({ sessionId: id }))
      }
    }
  })
  const read = many.readers.legacyProof
  const cursors: Parameters<typeof read>[0][] = []
  let stopAfter = 17
  many.readers.legacyProof = async (cursor) => {
    cursors.push(cursor)
    if (cursors.length > stopAfter) {
      throw new Error('Orca quit')
    }
    return read(cursor)
  }
  await many.launch().run()
  expect(companions(many.filename)).toContain(many.filename)
  // The next launch starts at the saved page and checks compares due again; then it finishes.
  cursors.length = 0
  stopAfter = Number.POSITIVE_INFINITY
  await many.launch().run()
  expect(cursors[0]).toMatchObject({ table: 0, check: true })
  expect(cursors[0]!.after).not.toBeNull()
  expect(many.errors.at(-1)).toMatchObject({ message: 'Orca quit' })
  expect(existsSync(many.filename)).toBe(false)
})

it('a kill switch that lands after the lock is taken keeps the original', async () => {
  const { filename, launch, errors } = await profile()
  let admitted = true
  const lock = async (name: string) => {
    // The rollout block turns deletion off while the delete is being prepared.
    admitted = false
    return fakeLease(name)
  }
  await launch('1.0.1', true, lock, undefined, () => admitted).run()

  expect(errors).toEqual([])
  expect(existsSync(filename)).toBe(true)
})

it('keeps the original if the owner changes during the final identity read', async () => {
  const { filename, launch, errors } = await profile()
  let owns = true
  const unchanged = held.legacySourceUnchanged
  const lock = async (name: string) => {
    vi.spyOn(held, 'legacySourceUnchanged').mockImplementationOnce(async (...args) => {
      const same = await unchanged(...args)
      owns = false
      return same
    })
    return fakeLease(name)
  }
  try {
    await launch('1.0.1', () => owns, lock).run()
    expect(errors).toEqual([])
    expect(owns).toBe(false)
    expect(existsSync(filename)).toBe(true)
  } finally {
    vi.restoreAllMocks()
  }
})
