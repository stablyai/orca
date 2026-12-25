import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'
import { isDismissedQuestion } from '../../../../../shared/owner-inbox/owner-inbox-entry'
import type { OwnerInboxAsker } from './owner-inbox-entry-rows'

const PANE = 'tab_a:11111111-1111-4111-8111-111111111111'
const PANE_MOVED_TO_OTHER_TAB = 'tab_b:11111111-1111-4111-8111-111111111111'
const OTHER_PANE = 'tab_a:22222222-2222-4222-8222-222222222222'

const terminalAsker: OwnerInboxAsker = {
  worktreeId: 'wt_1',
  paneKey: PANE,
  orcaSessionId: null,
  processIncarnation: 'pty_a:inc_1'
}
const chatAsker: OwnerInboxAsker = {
  worktreeId: 'wt_1',
  paneKey: null,
  orcaSessionId: 'chat_root',
  processIncarnation: null
}

describe('owner inbox entry store', () => {
  const directories: string[] = []
  const open: OrchestrationDb[] = []
  afterEach(() => {
    for (const db of open.splice(0)) {
      db.close()
    }
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })
  function databasePath(): string {
    const directory = mkdtempSync(join(tmpdir(), 'orca-owner-inbox-'))
    directories.push(directory)
    return join(directory, 'orchestration.db')
  }
  function openDb(path: string): OrchestrationDb {
    const db = new OrchestrationDb(path)
    open.push(db)
    return db
  }

  it('creates the table when an existing database opens, and keeps its rows through a reset and a reopen', () => {
    const path = databasePath()
    const current = openDb(path).db.pragma('user_version', { simple: true })
    open.pop()!.close()
    const old = new Database(path)
    old.exec('DROP TABLE owner_inbox_entries')
    old.close()

    const upgraded = openDb(path)
    expect(upgraded.db.pragma('user_version', { simple: true })).toBe(current)
    const question = upgraded.addOwnerInboxEntry({
      kind: 'question',
      asker: { ...terminalAsker, agent: 'claude', model: 'claude-opus-5-5' },
      title: 'Merge now?',
      body: 'The reviewer is out.',
      replies: { options: [{ label: 'Yes' }, { label: 'No' }] }
    })

    upgraded.resetAll()
    upgraded.resetTasks()
    upgraded.resetMessages()
    open.pop()!.close()

    expect(openDb(path).getOwnerInboxEntry(question.id)).toEqual({
      id: question.id,
      kind: 'question',
      worktreeId: 'wt_1',
      paneKey: PANE,
      orcaSessionId: null,
      title: 'Merge now?',
      body: 'The reviewer is out.',
      ask: { questions: [{ prompt: 'Merge now?', options: [{ label: 'Yes' }, { label: 'No' }] }] },
      state: 'open',
      answerText: null,
      closeNote: null,
      createdAt: question.createdAt,
      updatedAt: question.createdAt,
      closedAt: null,
      closedBy: null,
      revision: 1,
      agent: 'claude',
      model: 'claude-opus-5-5'
    })
  })

  it('lists an asker only its own questions, and keeps removed ones as history', () => {
    const db = openDb(':memory:')
    const mine = db.addOwnerInboxEntry({
      kind: 'question',
      asker: terminalAsker,
      title: 'mine',
      body: ''
    })
    const chat = db.addOwnerInboxEntry({
      kind: 'question',
      asker: chatAsker,
      title: 'a chat question',
      body: ''
    })
    db.addOwnerInboxEntry({
      kind: 'question',
      asker: { ...terminalAsker, paneKey: OTHER_PANE },
      title: 'another pane',
      body: ''
    })

    // The same pane after it moved to another tab is still the asker.
    const moved = { ...terminalAsker, paneKey: PANE_MOVED_TO_OTHER_TAB }
    expect(db.listOwnerInboxEntriesForAsker('question', moved).map((entry) => entry.id)).toEqual([
      mine.id
    ])
    expect(
      db.listOwnerInboxEntriesForAsker('question', chatAsker).map((entry) => entry.id)
    ).toEqual([chat.id])
    expect(
      db.listOwnerInbox({ paneKey: PANE_MOVED_TO_OTHER_TAB }).feed.map((entry) => entry.id)
    ).toEqual([mine.id])
    expect(() => db.removeOwnerInboxEntry('question', mine.id, chatAsker, undefined)).toThrowError(
      expect.objectContaining({ code: 'question_not_found' })
    )

    const removed = db.removeOwnerInboxEntry('question', mine.id, moved, 'recorded')
    expect(removed).toMatchObject({ state: 'removed', closeNote: 'recorded', closedBy: 'agent' })
    expect(removed.closedAt).not.toBeNull()
    expect(db.listOwnerInboxEntriesForAsker('question', terminalAsker)).toEqual([])
    expect(
      db
        .listOwnerInboxEntriesForAsker('question', terminalAsker, { all: true })
        .map((entry) => entry.id)
    ).toEqual([mine.id])
    expect(db.listOwnerInbox({ paneKey: PANE }).feed.map((entry) => entry.id)).toEqual([])
    expect(db.listOwnerInbox({ worktreeId: 'wt_1' }).feed).toHaveLength(2)
  })

  it('refuses an answer for a removed question and leaves it unanswered', () => {
    const db = openDb(':memory:')
    const withdrawn = db.addOwnerInboxEntry({
      kind: 'question',
      asker: terminalAsker,
      title: 'Withdrawn?',
      body: ''
    })
    db.removeOwnerInboxEntry('question', withdrawn.id, terminalAsker, undefined)

    expect(() => db.answerOwnerInboxQuestion(withdrawn.id, 'yes', 1)).toThrowError(
      expect.objectContaining({ code: 'answer_conflict' })
    )
    expect(db.getOwnerInboxEntry(withdrawn.id)).toMatchObject({
      state: 'removed',
      answerText: null
    })
  })

  it('keeps a question changing only while it waits, and its answer as when it closed', () => {
    const db = openDb(':memory:')
    const question = db.addOwnerInboxEntry({
      kind: 'question',
      asker: terminalAsker,
      title: 'Merge now?',
      body: '',
      replies: { options: [{ label: 'Yes' }, { label: 'No' }], recommended: 1 }
    })
    // The replies answer the title, whatever it becomes.
    expect(
      db.updateOwnerInboxEntry('question', question.id, terminalAsker, { title: 'Merge today?' })
    ).toMatchObject({
      ask: { questions: [{ prompt: 'Merge today?', options: [{ label: 'Yes' }, { label: 'No' }] }] }
    })

    expect(db.answerOwnerInboxQuestion(question.id, 'Wait', 2).entry).toMatchObject({
      closedBy: 'owner',
      closedAt: expect.any(Number)
    })
    expect(() =>
      db.updateOwnerInboxEntry('question', question.id, terminalAsker, { title: 'Too late' })
    ).toThrowError(expect.objectContaining({ code: 'question_not_open' }))
    expect(db.getOwnerInboxEntry(question.id)).toMatchObject({ title: 'Merge today?' })

    // The agent removing the answered question later keeps when, and by whom, it closed.
    db.db.prepare('UPDATE owner_inbox_entries SET closed_at = 1000 WHERE id = ?').run(question.id)
    const removed = db.removeOwnerInboxEntry('question', question.id, terminalAsker, 'recorded')
    expect(removed).toMatchObject({ state: 'removed', closedAt: 1000, closedBy: 'owner' })
    expect(isDismissedQuestion(removed)).toBe(false)
  })
})
