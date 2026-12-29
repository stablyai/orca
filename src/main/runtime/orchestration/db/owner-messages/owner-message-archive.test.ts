import { expect, it } from 'vitest'
import { OWNER_MESSAGE_ARCHIVE_PREVIEW_CHARS } from '#shared/owner-messages/owner-message'
import { OrchestrationDb } from '../orchestration-db'
import { readOwnerMessageArchivePage } from './owner-message-archive-reads'

const author = {
  worktreeId: 'wt_1',
  paneKey: null,
  orcaSessionId: 'session_1',
  processIncarnation: null,
  launchTokenHash: null,
  process: null,
  askerHost: null
}

function add(db: OrchestrationDb, title: string, worktreeId = 'wt_1', body = ''): string {
  return db.ownerMessages.add(
    { ...author, worktreeId },
    { kind: 'note', title, body, agent: null, model: null },
    100
  )!.id
}

const clear = (db: OrchestrationDb, id: string) =>
  db.ownerMessages.closeByOwner([{ id, revision: db.ownerMessages.get(id)!.revision }])

const page = (db: OrchestrationDb, limit: number, before?: { closedAt: number; id: string }) =>
  readOwnerMessageArchivePage(db, { limit, before })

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
    clear(db, ids[index]!)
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
  const picked = (id: string, at: number) => ({ messages: [{ id, closedAt: at }] })
  expect(db.ownerMessages.deleteArchived(picked(ids[1]!, 299))).toEqual({ deleted: 0, kept: [] })
  expect(
    db.ownerMessages.deleteArchived({
      messages: [
        { id: open, closedAt: 0 },
        { id: ids[1]!, closedAt: 300 }
      ]
    })
  ).toEqual(one)
  expect(db.ownerMessages.deleteArchived({ closedBefore: 200 })).toEqual(one)
  // A source's delete stops at the newest message its confirm counted.
  expect(db.ownerMessages.deleteArchived({ worktreeId: 'wt_1', closedAtMost: 300 })).toEqual(one)
  expect(page(db, 10).messages.map((message) => message.id)).toEqual([ids[4], ids[3]])
  expect(db.ownerMessages.listOpen(1_000_000).messages.map((message) => message.id)).toEqual([open])
  db.close()
})

it('keeps an answered question in the archive until its agent reads the answer', () => {
  const db = new OrchestrationDb(':memory:')
  const id = db.ownerMessages.add(
    author,
    { kind: 'question', title: 'Ship it?', body: '', agent: null, model: null },
    100
  )!.id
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

  const closedAt = db.ownerMessages.get(id)!.closedAt!
  expect(db.ownerMessages.deleteArchived({ messages: [{ id, closedAt }] })).toEqual({
    deleted: 0,
    kept: [id]
  })
  expect(db.ownerMessages.deleteArchived({ closedBefore: Number.MAX_SAFE_INTEGER })).toEqual({
    deleted: 0,
    kept: [id]
  })
  db.ownerQuestionAnswers.noteRead([id])
  expect(db.ownerMessages.deleteArchived({ messages: [{ id, closedAt }] })).toEqual({
    deleted: 1,
    kept: []
  })
  db.close()
})
