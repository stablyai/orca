import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'

const author = { worktreeId: 'wt_1', paneKey: null, orcaSessionId: null }
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function add(db: OrchestrationDb, title: string): string {
  return db.ownerMessages.add(author, { kind: 'note', title, body: '' }).id
}

it('archives what a database from before the archive had already closed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'owner-archive-'))
  dirs.push(dir)
  const file = join(dir, 'orchestration.db')
  const before = new OrchestrationDb(file)
  const cleared = add(before, 'cleared')
  add(before, 'open')
  before.ownerMessages.close(cleared, 'owner')
  before.db.exec('DROP INDEX idx_owner_messages_archive')
  before.close()

  const after = new OrchestrationDb(file)
  expect(after.ownerMessages.listArchived(10).messages).toMatchObject([
    { id: cleared, title: 'cleared', closedBy: 'owner' }
  ])
  expect(after.ownerMessages.listOpen().map((message) => message.title)).toEqual(['open'])
  after.close()
})

it('pages newest closed first, then by id, and never deletes an open message', () => {
  const db = new OrchestrationDb(':memory:')
  const ids = ['a', 'b', 'c', 'd'].map((title) => add(db, title))
  const open = ids[3]!
  const closedAt = [100, 300, 300]
  for (const [index, at] of closedAt.entries()) {
    db.ownerMessages.close(ids[index]!, 'agent')
    db.db.prepare('UPDATE owner_messages SET closed_at = ? WHERE id = ?').run(at, ids[index])
  }
  const tied = [ids[1]!, ids[2]!].toSorted()

  const page = db.ownerMessages.listArchived(2)
  expect(page.messages.map((message) => message.id)).toEqual(tied)
  expect(page.truncated).toBe(true)

  expect(db.ownerMessages.deleteArchived([open, ids[1]!])).toBe(1)
  expect(db.ownerMessages.deleteArchivedBefore(200)).toBe(1)
  expect(db.ownerMessages.listArchived(10).messages.map((message) => message.id)).toEqual([ids[2]])
  expect(db.ownerMessages.listOpen().map((message) => message.id)).toEqual([open])
  db.close()
})
