import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { reconcileLifecycleMessage } from '../../workers/lifecycle/lifecycle-reconciliation'
import { dispatchReportMailbox } from '../../workers/reports/dispatch-report-mailbox'
import type { DispatchContextRow } from '../orchestration-records'

let db: OrchestrationDb
afterEach(() => db.close())

function startTeam() {
  db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'handoff',
    coordinatorHandle: 'coord',
    coordinatorPaneKey: null
  })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 4,
    taskSpec: 'align docs',
    taskRunId: run.id,
    startOptions: { reviewBeforeDone: true }
  })
  const paneKey = 'tab_worker:11111111-1111-1111-8111-111111111111'
  db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: 'lead',
    paneKey,
    processIncarnation: 'process:1',
    worktreeId: 'workspace',
    setupState: 'not_applicable',
    effects: []
  })
  db.markWorkerDispatchReady(dispatch.id)
  const lead = db.getDispatchContextById(dispatch.id)!
  const helper = (handle: string) =>
    db.createDispatchContext({
      taskId: db.createTask({ runId: run.id, spec: 'check the candidate' }).id,
      creator: { kind: 'terminal', handle: 'lead', paneKey },
      maxDepth: 4,
      assigneeHandle: handle
    })
  return { lead, helper }
}

function send(worker: DispatchContextRow, phase: string, outcome = 'succeeded') {
  return db.commitWorkerDoneMessageMutation(() => {
    const msg = db.insertMessage({
      runId: worker.run_id,
      from: worker.assignee_handle!,
      to: dispatchReportMailbox(db, worker),
      subject: 'Finished',
      type: 'worker_done',
      body: 'Checked the manifest against all seven documents.',
      senderPaneKey: worker.assignee_pane_key ?? undefined,
      senderDispatchId: worker.id,
      payload: JSON.stringify({ taskId: worker.task_id, dispatchId: worker.id, phase, outcome })
    })
    const result = reconcileLifecycleMessage(db, msg)
    return { msg, result }
  })
}

it('keeps rejected completions out of the coordinator inbox until the latest helper passes the same revision', () => {
  const { lead, helper } = startTeam()
  const a = 'a'.repeat(40)
  const b = 'b'.repeat(64)
  const done = (id: string) => send(lead, `reviewed:${id}`)
  expect(() => done(a)).toThrow(/fresh read-only/)
  const first = helper('one')
  expect(() => done(a)).toThrow(/still active/)
  const revise = send(first, `review-revise:${a}`)
  expect(revise.result.action).toBe('completed')
  expect(revise.msg.to_handle).toBe(`dispatch:${lead.id}`)
  db.markAsRead([revise.msg.id], { kind: 'orca' })
  expect(() => done(a)).toThrow(/did not pass/)
  const pass = send(helper('two'), `review-pass:${b}`)
  expect(() => done(b)).toThrow(/outstanding/)
  db.markAsRead([pass.msg.id], { kind: 'orca' })
  expect(() => done(a)).toThrow(/did not pass/)
  expect(db.getTask(lead.task_id)?.status).toBe('dispatched')
  const count = () =>
    db.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE to_handle=?').get(`run:${lead.run_id}`)
      ?.n
  expect(count()).toBe(0)
  const accepted = done(b)
  expect(accepted.result.action).toBe('completed')
  expect(reconcileLifecycleMessage(db, accepted.msg).action).toBe('completed')
  expect(count()).toBe(1)
})

it('does not reuse a pass across another helper dispatch and allows an explicit failure', () => {
  const { lead, helper } = startTeam()
  const id = 'a'.repeat(40)
  const pass = send(helper('one'), `review-pass:${id}`)
  const later = send(helper('two'), `review-revise:${id}`)
  db.markAsRead([pass.msg.id, later.msg.id], { kind: 'orca' })
  expect(() => send(lead, `reviewed:${id}`)).toThrow(/did not pass/)
  expect(send(lead, '', 'failed').result.action).toBe('failed')
})

it('invalidates review when an earlier helper finishes after the reviewer', () => {
  const { lead, helper } = startTeam()
  const id = 'e'.repeat(64)
  const writer = helper('writer')
  const pass = send(helper('reviewer'), `review-pass:${id}`)
  const late = send(writer, 'edits')
  db.markAsRead([pass.msg.id, late.msg.id], { kind: 'orca' })
  expect(() => send(lead, `reviewed:${id}`)).toThrow(/arrived after review/)
})

it('requires another review after a change of scope even when the lead read that message', () => {
  const { lead, helper } = startTeam()
  const id = 'f'.repeat(64)
  const pass = send(helper('reviewer'), `review-pass:${id}`)
  const change = db.insertMessage({
    runId: lead.run_id,
    from: 'coord',
    to: `dispatch:${lead.id}`,
    subject: 'Switch to automatic migration',
    type: 'status'
  })
  db.markAsRead([pass.msg.id, change.id], { kind: 'orca' })
  expect(() => send(lead, `reviewed:${id}`)).toThrow(/arrived after review/)
  expect(db.getTask(lead.task_id)?.status).toBe('dispatched')
})
