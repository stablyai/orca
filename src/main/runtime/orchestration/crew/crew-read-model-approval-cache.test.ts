import { afterEach, describe, expect, it, vi } from 'vitest'
import { CrewReadModel } from './crew-read-model'
import { fixture } from './crew-read-model.test-fixture'
import type { CrewInvalidation } from './crew-changes'
import { approvalReportId } from '../workers/approvals/worker-approval-report'
import type { WorkerApprovalPayload } from '../../../../shared/orchestration/approvals/worker-approval-payload'

describe('CrewReadModel approval cards across a retained one-shot host', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows a new approval after an unrelated party subscribes to the retained host', () => {
    vi.useFakeTimers()
    const f = fixture()
    const dispatch = f.assign('term_worker')
    let wake: ((facets: CrewInvalidation) => void) | undefined
    const model = new CrewReadModel(
      () => f.deps,
      (next) => {
        wake = next
        return () => undefined
      }
    )
    const approvals = () =>
      model
        .read('term_coord')
        .sections.managing.flatMap((row) => (row.approvals ?? []).map((entry) => entry.approval))

    // A chat's approval feed reads its crew with nobody listening; the host is retained.
    expect(approvals()).toEqual([])
    // An unrelated chat's strip subscribes and reads only its own rows.
    const unsubscribe = model.subscribe(() => undefined, 'term_peer')
    model.read('term_peer')

    const approval: WorkerApprovalPayload = {
      v: 1,
      approvalId: 'prompt-1',
      state: 'open',
      worker: { handle: 'term_worker', dispatchId: dispatch.id, taskId: dispatch.task_id },
      summary: { title: 'Run check', detail: null, reason: null },
      allowedActions: ['allow', 'deny']
    }
    f.db.insertMessage({
      id: approvalReportId(dispatch.id, approval.approvalId, 'open'),
      from: 'term_worker',
      senderDispatchId: dispatch.id,
      to: `run:${f.run.id}`,
      subject: 'Worker is waiting for permission',
      body: 'Permission prompt',
      type: 'escalation',
      runId: f.run.id,
      payload: JSON.stringify({ approval })
    })
    wake?.(
      Object.assign(new Set(['traffic'] as const), {
        trafficAddresses: new Set([`run:${f.run.id}`])
      })
    )

    expect(approvals()).toEqual([approval])
    unsubscribe()
  })
})
