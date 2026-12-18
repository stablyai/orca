import { expect, it, onTestFinished } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { applyEscalationToDispatch } from './coordinator-escalation-triage'

it.each([
  'null',
  '{not json',
  JSON.stringify({ taskId: { id: 1 }, dispatchId: 'd' }),
  JSON.stringify({ taskId: ['t'], dispatchId: 'd' }),
  JSON.stringify({ taskId: 't', dispatchId: 7 })
])('rejects the escalation with the malformed payload %s', (payload) => {
  const db = new OrchestrationDb(':memory:')
  onTestFinished(() => db.close())
  const msg = db.insertMessage({
    from: 'term_worker',
    to: 'term_coordinator',
    subject: 'Stuck',
    type: 'escalation',
    payload
  })
  const logs: string[] = []

  expect(applyEscalationToDispatch(db, msg, (line) => logs.push(line))).toBeNull()
  expect(logs).toEqual(['Rejected escalation from term_worker: missing exact Dispatch binding'])
})
