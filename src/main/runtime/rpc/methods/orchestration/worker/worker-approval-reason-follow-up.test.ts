import { afterEach, expect, it, vi } from 'vitest'
import { setImmediate } from 'node:timers/promises'
import { getFollowUpDispatch } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import {
  approvalReportId,
  readApprovalReport
} from '../../../../orchestration/workers/approvals/worker-approval-report'
import { createWorkerReleaseFixture } from './release/worker-release.test-fixture'

const PROMPT = 'apr_fixture'
const REASON = 'Allow the worker to report its result'

afterEach(() => vi.restoreAllMocks())

it.each(['before', 'during'] as const)(
  'keeps an approval reason on a worker dispatch that finishes %s fallback delivery',
  async (timing) => {
    const fixture = createWorkerReleaseFixture()
    const { db, runtime, call } = fixture
    try {
      const { taskId, dispatchId } = await fixture.startWorker()
      const target = `dispatch:${dispatchId}`
      const finish = () =>
        call('orchestration.send', {
          from: 'term_worker',
          subject: 'Completed',
          type: 'worker_done',
          payload: JSON.stringify({ taskId, dispatchId, outcome: 'succeeded' })
        })
      vi.spyOn(runtime, 'coordinatorApprovalsEnabled').mockReturnValue(true)
      vi.spyOn(runtime.terminalWorkerApprovals, 'isHeld').mockReturnValue(true)
      vi.spyOn(runtime.terminalWorkerApprovals, 'answer').mockImplementation(async () => {
        if (timing === 'before') {
          await finish()
        }
        return {
          ok: true,
          reasonDelivered: false,
          approval: {
            v: 1,
            approvalId: PROMPT,
            state: 'open',
            worker: { handle: 'term_worker', dispatchId, taskId },
            summary: { title: 'Bash', detail: null, reason: null },
            allowedActions: ['allow']
          }
        }
      })
      const receipt = await call('orchestration.approvalAnswer', {
        from: 'term_coord',
        dispatch: dispatchId,
        prompt: PROMPT,
        decision: 'allow',
        reason: REASON
      })
      expect(receipt).toMatchObject({ decision: 'allow' })
      if (timing === 'during') {
        expect(db.getUnreadMessages(target).map(({ body }) => body)).toEqual([REASON])
        await finish()
      }

      await setImmediate()
      const approval = db.getMessageById(approvalReportId(dispatchId, PROMPT, 'closed'))
      expect(approval && readApprovalReport(approval)).toMatchObject({
        worker: { dispatchId },
        outcome: { decision: 'allow', reason: REASON, reasonDelivered: false }
      })
      const before = {
        state: db.getTask(taskId)?.status,
        followUp: getFollowUpDispatch(db, dispatchId)?.id ?? null,
        marked: db.getDispatchContextById(dispatchId)?.follow_up_mail_at ?? null,
        pending: db.getUnreadMessages(target).map(({ subject }) => subject)
      }
      expect(before).toEqual({ state: 'completed', followUp: null, marked: null, pending: [] })

      const next = await call('orchestration.send', {
        from: 'term_coord',
        to: target,
        subject: 'Real follow-up',
        body: 'Review the completed result'
      })
      expect(next).toMatchObject({ followUpOf: dispatchId, state: 'ready' })
      const followUp = getFollowUpDispatch(db, dispatchId)
      expect(followUp && db.getTask(followUp.task_id)?.spec).toBe('Review the completed result')
      expect(
        followUp && db.getAllMessages(`dispatch:${followUp.id}`).map(({ subject }) => subject)
      ).not.toContain('Allowed: Bash')
    } finally {
      db.close()
    }
  }
)

it('continues the worker with an unread deny reason after it reports', async () => {
  const fixture = createWorkerReleaseFixture()
  const { db, runtime, call } = fixture
  try {
    const { taskId, dispatchId } = await fixture.startWorker()
    const target = `dispatch:${dispatchId}`
    vi.spyOn(runtime, 'coordinatorApprovalsEnabled').mockReturnValue(true)
    vi.spyOn(runtime.terminalWorkerApprovals, 'isHeld').mockReturnValue(true)
    vi.spyOn(runtime.terminalWorkerApprovals, 'answer').mockResolvedValue({
      ok: true,
      reasonDelivered: false,
      approval: {
        v: 1,
        approvalId: PROMPT,
        state: 'open',
        worker: { handle: 'term_worker', dispatchId, taskId },
        summary: { title: 'Bash', detail: null, reason: null },
        allowedActions: ['deny']
      }
    })
    const receipt = await call('orchestration.approvalAnswer', {
      from: 'term_coord',
      dispatch: dispatchId,
      prompt: PROMPT,
      decision: 'deny',
      reason: REASON
    })
    expect(receipt).toMatchObject({ decision: 'deny', reasonMessageId: expect.any(String) })
    expect(db.getUnreadMessages(target).map(({ subject }) => subject)).toEqual(['Denied: Bash'])

    await call('orchestration.send', {
      from: 'term_worker',
      subject: 'Completed',
      type: 'worker_done',
      payload: JSON.stringify({ taskId, dispatchId, outcome: 'succeeded' })
    })
    await vi.waitFor(() => expect(getFollowUpDispatch(db, dispatchId)).toBeDefined())
    const followUp = getFollowUpDispatch(db, dispatchId)
    expect(
      followUp && db.getAllMessages(`dispatch:${followUp.id}`).map(({ subject }) => subject)
    ).toContain('Denied: Bash')
  } finally {
    db.close()
  }
})
