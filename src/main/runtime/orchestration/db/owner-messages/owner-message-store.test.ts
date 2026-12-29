import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'

const PANE = 'tab_a:11111111-1111-4111-8111-111111111111'
const MOVED = 'tab_b:11111111-1111-4111-8111-111111111111'
const OTHER = 'tab_a:22222222-2222-4222-8222-222222222222'
const author = (paneKey: string | null, orcaSessionId: string | null = null) => ({
  worktreeId: null,
  paneKey,
  orcaSessionId,
  processIncarnation: paneKey === null ? null : 'pty_1:1',
  launchTokenHash: paneKey === null ? null : 'launch_hash',
  process: null,
  askerHost: null
})
const note = (title: string, body = '') => ({
  kind: 'note' as const,
  title,
  body,
  agent: null,
  model: null
})

describe('owner messages', () => {
  let directory = ''
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'orca-owner-messages-'))
  })
  afterEach(() => rmSync(directory, { recursive: true, force: true }))

  it('keeps messages from a table made before the agent and model were noted', () => {
    const path = join(directory, 'orchestration.db')
    new OrchestrationDb(path).close()
    const old = new Database(path)
    old.exec(`ALTER TABLE owner_messages DROP COLUMN agent;
      ALTER TABLE owner_messages DROP COLUMN model;
      INSERT INTO owner_messages (id, kind, title, created_at) VALUES ('note_old', 'note', 'Old', 1)`)
    old.close()

    const db = new OrchestrationDb(path)
    db.ownerMessages.add(author(null), { ...note('New'), agent: 'claude', model: 'opus' }, 20)

    expect(db.ownerMessages.listOpen(1_000_000).messages).toMatchObject([
      { title: 'Old', agent: null, model: null },
      { title: 'New', agent: 'claude', model: 'opus' }
    ])
    db.close()
  })

  it('refuses an author past its open limit, by pane leaf or session, and no one else', () => {
    const db = new OrchestrationDb(join(directory, 'limit.db'))
    const store = db.ownerMessages
    expect(store.add(author(PANE), note('one'), 2)).not.toBeNull()
    expect(store.add(author(MOVED), note('two'), 2)).not.toBeNull()
    expect(store.add(author(PANE), note('three'), 2)).toBeNull()
    expect(store.add(author(OTHER), note('other'), 2)).not.toBeNull()
    expect(store.add(author(null, 's1'), note('chat'), 1)).not.toBeNull()
    expect(store.add(author(null, 's1'), note('chat again'), 1)).toBeNull()

    const [first] = store.listOf(author(PANE), 'note')
    expect(() => store.removeOwn('note', first.id, author(OTHER), undefined)).toThrow()
    expect(store.removeOwn('note', first.id, author(MOVED), undefined).changed).toBe(true)
    expect(store.add(author(PANE), note('three'), 2)).not.toBeNull()
    db.close()
  })

  it('lists open messages up to the byte budget and counts the rest', () => {
    const db = new OrchestrationDb(join(directory, 'budget.db'))
    const store = db.ownerMessages
    for (const title of ['a', 'b', 'c']) {
      store.add(author(null, `s_${title}`), note(title, 'x'.repeat(1000)), 20)
    }
    const [one] = store.listOpen(Number.MAX_SAFE_INTEGER).messages
    const budget = 2 * Buffer.byteLength(JSON.stringify(one)) + 10
    const listed = store.listOpen(budget)
    expect(listed.messages.map((message) => message.title)).toEqual(['a', 'b'])
    expect(listed.omitted).toBe(1)
    const [first] = listed.messages
    expect(store.closeByOwner([{ id: first.id, revision: first.revision + 1 }])).toBe(0)
    expect(
      store.closeByOwner([
        { id: first.id, revision: first.revision },
        { id: 'missing', revision: 1 }
      ])
    ).toBe(1)
    expect(store.listOpen(budget).messages.map((message) => message.title)).toEqual(['b', 'c'])
    db.close()
  })
})
