import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { OWNER_MESSAGE_ARCHIVE_PREVIEW_CHARS } from '#shared/owner-messages/owner-message'
import { OrchestrationDb } from '../orchestration-db'
import { readOwnerMessageArchivePage } from './owner-message-archive-reads'

const author = {
  worktreeId: 'wt_1',
  paneKey: null,
  orcaSessionId: null,
  processIncarnation: null,
  launchTokenHash: null,
  askerHost: null
}
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function add(db: OrchestrationDb, title: string, worktreeId = 'wt_1', body = ''): string {
  return db.ownerMessages.add(
    { ...author, worktreeId },
    { kind: 'note', title, body, agent: null, model: null }
  ).id
}

const page = (db: OrchestrationDb, limit: number, before?: { closedAt: number; id: string }) =>
  readOwnerMessageArchivePage(db, { limit, before })

it('archives what a database from before the archive had already closed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'owner-archive-'))
  dirs.push(dir)
  const file = join(dir, 'orchestration.db')
  const before = new OrchestrationDb(file)
  const cleared = add(before, 'cleared')
  add(before, 'open')
  before.ownerMessages.closeByOwner(cleared)
  before.db.exec('DROP INDEX idx_owner_messages_archive')
  before.close()

  const after = new OrchestrationDb(file)
  expect(page(after, 10).messages).toMatchObject([
    { id: cleared, title: 'cleared', closedBy: 'owner' }
  ])
  expect(after.ownerMessages.listOpen().map((message) => message.title)).toEqual(['open'])
  after.close()
})

it('pages newest closed first, then by id, and never deletes an open message', () => {
  const db = new OrchestrationDb(':memory:')
  const ids = ['a', 'b', 'c', 'd', 'e'].map((title) =>
    add(
      db,
      title,
      title === 'e' ? 'wt_2' : 'wt_1',
      'x'.repeat(OWNER_MESSAGE_ARCHIVE_PREVIEW_CHARS + 1)
    )
  )
  const open = add(db, 'open')
  const closedAt = [100, 300, 300, 400, 500]
  for (const [index, at] of closedAt.entries()) {
    db.ownerMessages.closeByOwner(ids[index]!)
    db.db.prepare('UPDATE owner_messages SET closed_at = ? WHERE id = ?').run(at, ids[index])
  }
  const tied = [ids[1]!, ids[2]!].toSorted()

  const first = page(db, 2)
  expect(first.messages.map((message) => message.id)).toEqual([ids[4], ids[3]])
  expect(first.truncated).toBe(true)
  expect(first.messages[0]).toMatchObject({
    bodyCut: true,
    body: 'x'.repeat(OWNER_MESSAGE_ARCHIVE_PREVIEW_CHARS)
  })
  const second = page(db, 2, first.messages[1])
  expect(second.messages.map((message) => message.id)).toEqual(tied)
  expect(page(db, 2, second.messages[0]).messages.map((message) => message.id)).toEqual([
    tied[1],
    ids[0]
  ])

  const one = { deleted: 1, kept: [] }
  expect(db.ownerMessages.deleteArchived({ ids: [open, ids[1]!] })).toEqual(one)
  expect(db.ownerMessages.deleteArchived({ closedBefore: 200 })).toEqual(one)
  // A source's delete stops at the newest message its confirm counted.
  expect(db.ownerMessages.deleteArchived({ worktreeId: 'wt_1', closedAtMost: 300 })).toEqual(one)
  expect(page(db, 10).messages.map((message) => message.id)).toEqual([ids[4], ids[3]])
  expect(db.ownerMessages.listOpen().map((message) => message.id)).toEqual([open])
  db.close()
})

it('keeps an answered question in the archive until its agent reads the answer', () => {
  const db = new OrchestrationDb(':memory:')
  const id = db.ownerMessages.add(author, {
    kind: 'question',
    title: 'Ship it?',
    body: '',
    agent: null,
    model: null
  }).id
  const mailId = `msg_question_answer_${id}`
  db.ownerQuestionAnswers.answer(id, 'Yes', 1, mailId)
  db.messages.insertMessage({
    id: mailId,
    from: 'owner',
    to: 'term_asker',
    type: 'status',
    subject: 'Answer: Ship it?',
    body: 'notice'
  })

  // The asker reads the answer from this row, and the question reopens from it if the asker ends first.
  expect(db.ownerMessages.deleteArchived({ ids: [id] })).toEqual({ deleted: 0, kept: [id] })
  expect(db.ownerMessages.deleteArchived({ closedBefore: Number.MAX_SAFE_INTEGER })).toEqual({
    deleted: 0,
    kept: [id]
  })
  db.db.prepare('UPDATE messages SET read = 1 WHERE id = ?').run(mailId)
  expect(db.ownerMessages.deleteArchived({ ids: [id] })).toEqual({ deleted: 1, kept: [] })
  db.close()
})
