import { expect, it } from 'vitest'
import type { WorkerApprovalPayload } from '#shared/orchestration/approvals/worker-approval-payload'
import { workerCardColor, USER_CARD, COORDINATOR_CARD } from './approval-card-color'

const request: WorkerApprovalPayload = {
  v: 1,
  approvalId: 'read',
  worker: { handle: 'worker', dispatchId: 'dispatch', taskId: 'task' },
  state: 'open',
  allowedActions: ['allow', 'deny'],
  summary: { title: 'Read file?', detail: null, reason: null }
}

it('distinguishes delegated approvals from those only a person can allow', () => {
  expect(workerCardColor(request, true, true)).toBe(COORDINATOR_CARD)
  expect(workerCardColor(request, false, true)).toBe(USER_CARD)
  expect(workerCardColor({ ...request, personOnly: true }, true, true)).toBe(USER_CARD)
})

it('leaves disabled, unresolved, closed and non-approvable requests alone', () => {
  expect(workerCardColor(request, true, false)).toBeUndefined()
  expect(workerCardColor(request, false, false)).toBeUndefined()
  expect(workerCardColor(request, undefined, true)).toBeUndefined()
  expect(workerCardColor({ ...request, state: 'answered' }, true, true)).toBeUndefined()
  expect(workerCardColor({ ...request, allowedActions: ['deny'] }, true, true)).toBeUndefined()
})
