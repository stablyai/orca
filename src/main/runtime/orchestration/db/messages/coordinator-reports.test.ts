import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { formatMessageBanner } from '../../mailbox/formatting/message-formatting'
import { reportIntervalMs } from './coordinator-reports'

let db: OrchestrationDb
let directory: string | undefined
afterEach(() => {
  db?.close()
  if (directory) {
    rmSync(directory, { recursive: true, force: true })
    directory = undefined
  }
  vi.useRealTimers()
})

function setup(path = ':memory:') {
  db = new OrchestrationDb(path)
  const run = db.createRun({
    objective: 'review',
    coordinatorHandle: 'terminalA',
    coordinatorPaneKey: null
  })
  const mail = { runId: run.id, to: `run:${run.id}`, subject: 'report', from: 'sender' }
  return { mail, report: { ...mail, purpose: 'report' as const } }
}

it('keeps native replies out of all delivery reads until one release, across reopen and rebind', () => {
  directory = mkdtempSync(join(tmpdir(), 'orca-held-mail-'))
  const path = join(directory, 'test.db')
  const { mail, report } = setup(path)
  const body = '  汉字\n"}, {"id":"pretend"\n  '
  const a = db.insertMessage({ ...report, to: 'terminalA', body })
  const b = db.insertMessage({ ...report, from: 'other', threadId: a.id, replyTo: a.id, body })
  expect(a.held).toBe(true)
  expect(b.dueAt).toBe(a.dueAt)
  db.close()
  db = new OrchestrationDb(path)
  db.bindRun({ runId: mail.runId, coordinatorHandle: 'terminalB', coordinatorPaneKey: null })
  expect(db.getUnreadRunMailbox(mail.runId)).toEqual([])
  expect(db.getMessageById(a.id)?.read).toBe(0)
  expect(db.getMailboxesWithPointerWork([mail.to]).size).toBe(0)
  expect(db.hasUnreadMessages(mail.to)).toBe(false)
  expect(db.getUndeliveredUnreadMessages(mail.to)).toEqual([])
  expect(db.getUndeliveredUnreadMailboxHandles()).not.toContain(mail.to)
  expect(db.reports.pending(mail.to).map((m) => m.id)).toEqual([a.id, b.id])
  const action = db.insertMessage({ ...mail, to: 'terminalB', type: 'question' })
  expect(db.getUndeliveredUnreadMessages(mail.to).map((m) => m.id)).toEqual([action.id])
  expect(db.reports.releaseDue(Date.parse(a.dueAt!))).toBeUndefined()
  expect(db.reports.members(action.id).map((m) => [m.id, m.sender, m.body])).toEqual([
    [a.id, 'sender', body],
    [b.id, 'other', body]
  ])
  const text = formatMessageBanner(action, { peerMail: db })
  expect(text).toContain(JSON.stringify(body))
  expect(text).toContain(b.id)
  db.markAsRead([b.id], { kind: 'reply' })
  expect(db.getMessageById(a.id)?.read).toBe(0)
  expect(db.getMessageById(b.id)?.reply_to).toBe(a.id)
})

it('recovers only unread members left behind by an older reader on startup', () => {
  const { mail, report } = setup()
  const first = db.insertMessage(report)
  const read = db.insertMessage(report)
  const orphan = db.insertMessage(report)
  db.reports.releaseDue(Date.parse(first.dueAt!))
  db.db.prepare('UPDATE messages SET read = 1 WHERE id IN (?, ?)').run(first.id, read.id)

  const complete = db.insertMessage(report)
  const taken = db.insertMessage({ ...mail, purpose: 'act' })
  db.markAsDelivered([taken.id], mail.to)
  db.markAsRead([taken.id], { kind: 'shell' })
  const waiting = db.insertMessage(report)
  const action = db.insertMessage({ ...mail, purpose: 'act' })
  const held = db.insertMessage(report)

  expect(db.getUnreadMessages(mail.to).map((m) => m.id)).toEqual([action.id])
  db.reports.start(60, () => {})
  expect(db.getUndeliveredUnreadMessages(mail.to).map((m) => m.id)).toEqual([orphan.id, action.id])
  expect(db.reports.members(first.id).map((m) => m.id)).toEqual([first.id, read.id])
  expect(db.reports.members(taken.id)).toMatchObject([{ id: complete.id, delivered_at: null }])
  expect(db.reports.members(action.id).map((m) => m.id)).toEqual([waiting.id])
  expect(db.reports.pending(mail.to).map((m) => m.id)).toEqual([held.id])
})

it('requeues unread siblings if a reply consumes the release before the batch is taken', () => {
  const { report } = setup()
  const first = db.insertMessage(report)
  const second = db.insertMessage(report)
  const due = Date.parse(first.dueAt!)
  db.reports.releaseDue(due)
  db.markAsRead([first.id], { kind: 'reply' })
  expect(db.reports.pending(report.to).map((row) => row.id)).toEqual([second.id])
  expect(db.reports.releaseDue(due + 60_000)).toBe(report.to)
  expect(db.getUndeliveredUnreadMessages(report.to).map((row) => row.id)).toEqual([second.id])
})

it('uses the oldest acceptance time across setting changes, with one cut-off per Run', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const { report } = setup()
  const a = db.insertMessage(report)
  vi.setSystemTime(Date.now() + 30_000)
  db.insertMessage(report)
  db.reports.configure(1)
  const due = Date.parse(a.dueAt!) - 59 * 60_000
  expect(db.reports.releaseDue(due - 1)).toBeUndefined()
  expect(db.reports.releaseDue(due)).toBe(report.to)
  expect(db.reports.members(a.id)).toHaveLength(2)
  vi.setSystemTime(due)
  const b = db.insertMessage(report)
  expect(db.reports.releaseDue(due + 59_999)).toBeUndefined()
  expect(db.reports.releaseDue(due + 60_000)).toBe(report.to)
  expect(db.reports.members(b.id).map((m) => m.id)).toEqual([b.id])
  expect(db.reports.releaseDue(due + 120_000)).toBeUndefined()
})

it('rolls back the native insert when hold storage fails and never holds urgent or worker mail', () => {
  const { report } = setup()
  db.db.exec(
    "CREATE TRIGGER fail_hold BEFORE INSERT ON coordinator_reports BEGIN SELECT RAISE(ABORT, 'storage failure'); END"
  )
  expect(() => db.insertMessage(report)).toThrow('storage failure')
  expect(db.getInbox()).toEqual([])
  for (const row of [
    db.insertMessage({ ...report, priority: 'high' }),
    db.insertMessage({ ...report, to: 'dispatch:worker' }),
    db.insertMessage({ ...report, type: 'handoff' }),
    db.insertMessage({ ...report, type: 'worker_done' }),
    db.insertMessage({ ...report, type: 'decision_gate' })
  ]) {
    expect(row.read).toBe(0)
    expect(row.held).toBeUndefined()
  }
  for (const value of [0, 1441, 1.5, '30', null]) {
    expect(() => reportIntervalMs(value)).toThrow(RangeError)
  }
})

it('keeps a closed coordinator blocked without starving a different Run, then resumes on rebind', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const { report } = setup()
  const other = db.createRun({
    objective: 'other',
    coordinatorHandle: 'other',
    coordinatorPaneKey: null
  })
  let closed = true
  const wakes: string[] = []
  db.reports.start(
    1,
    (to) => wakes.push(to),
    (id) => (closed && id === report.runId ? 'closed' : 'open')
  )
  db.insertMessage(report)
  db.insertMessage({ ...report, to: `run:${other.id}`, runId: other.id })
  await Promise.resolve()
  await vi.advanceTimersByTimeAsync(120_000)
  expect(wakes).toEqual([`run:${other.id}`])
  expect(db.reports.pending(report.to)).toHaveLength(1)
  closed = false
  db.reports.rebound(report.runId)
  await Promise.resolve()
  await vi.advanceTimersByTimeAsync(1)
  expect(wakes).toEqual([`run:${other.id}`, report.to])
})

it('keeps report membership at the Run when terminal and session aliases alternate', () => {
  const { mail, report } = setup()
  const { runId } = mail
  const session = testOrcaSessionId('00000000-0000-4000-8000-000000000009')
  db.bindRun({
    runId,
    coordinatorHandle: 'terminalB',
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: session
  })
  const ids = [mail.to, 'terminalB', `orca_session_id:${session}`].map(
    (to) => db.insertMessage({ ...report, to }).id
  )
  const action = db.insertMessage({ ...mail, priority: 'urgent' })
  expect(db.reports.members(action.id).map((r) => r.id)).toEqual(ids)
})

it('releases each held report to a linked chat and resumes batching when the connector moves away', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const { report } = setup()
  let linked = false
  const wakes: string[] = []
  db.reports.start(
    1,
    (to) => wakes.push(to),
    () => (linked ? 'linked' : 'open')
  )
  const ids = [db.insertMessage(report).id, db.insertMessage(report).id]
  linked = true
  db.reports.rebound(report.runId)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(wakes).toEqual([report.to])
  expect(db.getUnreadRunMailbox(report.runId).map((m) => m.id)).toEqual(ids)
  expect(db.reports.members(ids[0]!)).toEqual([])
  expect(db.reports.pending(report.to)).toEqual([])
  expect(db.insertMessage(report).held).toBeUndefined()

  linked = false
  const first = db.insertMessage(report)
  const second = db.insertMessage(report)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(wakes).toEqual([report.to, report.to])
  expect(db.reports.members(first.id).map((m) => m.id)).toEqual([first.id, second.id])
})

it.each(['open', 'linked'] as const)(
  'recovers a persisted block on startup with a %s coordinator',
  async (target) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    directory = mkdtempSync(join(tmpdir(), 'orca-blocked-mail-'))
    const path = join(directory, 'test.db')
    const { report } = setup(path)
    db.reports.start(
      1,
      () => {},
      () => 'closed'
    )
    const first = db.insertMessage(report)
    const second = db.insertMessage(report)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(db.reports.pending(report.to)).toHaveLength(2)
    db.close()

    db = new OrchestrationDb(path)
    const wakes: string[] = []
    db.reports.start(
      1,
      (to) => wakes.push(to),
      () => target
    )
    await vi.advanceTimersByTimeAsync(1)
    expect(wakes).toEqual([report.to])
    expect(db.getUnreadRunMailbox(report.runId).map((m) => m.id)).toEqual(
      target === 'linked' ? [first.id, second.id] : [first.id]
    )
  }
)
