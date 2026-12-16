import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkerApprovalPayload } from '../../../../../../shared/orchestration/approvals/worker-approval-payload'
import type { PluginHookChainOutcome } from '../../../../../../shared/plugins/workers/plugin-hook-chain'
import { setPluginHookRunner } from '../../../../../plugins/hooks/plugin-hook-dispatch'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { approvalReportId } from '../../../../orchestration/workers/approvals/worker-approval-report'
import { answerWorkerApproval } from './worker-approval-answer'

const WORKER = 'term_worker_1'
const APPROVAL_ID = 'apr_hook_1'

let db: OrchestrationDb | undefined

afterEach(() => {
  setPluginHookRunner(null)
  db?.close()
  db = undefined
})

/** A terminal worker with one open request, reported to its coordinator as Orca reports it. */
function setup() {
  const database = new OrchestrationDb(':memory:')
  db = database
  const run = database.createRun({
    objective: 'approval policy hook',
    coordinatorHandle: 'term_coord_1',
    coordinatorPaneKey: null
  })
  const task = database.createTask({ runId: run.id, spec: 'post the summary' })
  const dispatch = database.createDispatchContext({
    taskId: task.id,
    assigneeHandle: WORKER,
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  const open: WorkerApprovalPayload = {
    v: 1,
    approvalId: APPROVAL_ID,
    state: 'open',
    worker: { handle: WORKER, dispatchId: dispatch.id, taskId: task.id },
    summary: {
      title: 'Post a message',
      tool: 'mcp__chat__send',
      detail: '{"channel":"team","text":"done"}',
      reason: null
    },
    allowedActions: ['allow', 'deny']
  }
  database.insertMessage({
    id: approvalReportId(dispatch.id, APPROVAL_ID, 'open'),
    from: WORKER,
    to: 'term_coord_1',
    subject: 'Worker is waiting for permission',
    payload: JSON.stringify({ dispatchId: dispatch.id, handle: WORKER, approval: open })
  })
  const answer = vi.fn(async () => ({
    ok: true as const,
    approval: open,
    optionLabel: 'Yes',
    reasonDelivered: true
  }))
  const runtime = {
    getOrchestrationDb: () => database,
    notifyMessageArrived: () => {},
    terminalWorkerApprovals: { isHeld: () => true, answer }
  }
  return {
    dispatch,
    answer,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answerWorkerApproval reads only these three runtime members.
    runtime: runtime as unknown as Parameters<typeof answerWorkerApproval>[1]['runtime']
  }
}

function installRunner(outcome: PluginHookChainOutcome) {
  const run = vi.fn(async (_event: string, _payload: unknown) => outcome)
  setPluginHookRunner({ wants: (event) => event === 'orchestration.approval.before', run })
  return run
}

describe('orchestration.approval.before', () => {
  it("refuses a coordinator's allow before anything reaches the worker, leaving the request open", async () => {
    const { dispatch, answer, runtime } = setup()
    const run = installRunner({
      kind: 'deny',
      pluginKey: 'policy',
      reason: 'chat posts wait for a person'
    })

    await expect(
      answerWorkerApproval(
        {
          dispatch: dispatch.id,
          prompt: APPROVAL_ID,
          decision: 'allow',
          reason: 'looks fine',
          from: 'term_coord_1'
        },
        { runtime },
        { answeredBy: 'coordinator', reason: 'looks fine' }
      )
    ).rejects.toMatchObject({
      code: 'denied_by_plugin',
      data: {
        event: 'orchestration.approval.before',
        pluginKey: 'policy',
        reason: 'chat posts wait for a person'
      }
    })
    expect(answer).not.toHaveBeenCalled()
    expect(db!.getMessageById(approvalReportId(dispatch.id, APPROVAL_ID, 'closed'))).toBeUndefined()
    expect(run).toHaveBeenCalledWith('orchestration.approval.before', {
      approvalId: APPROVAL_ID,
      dispatchId: dispatch.id,
      taskId: dispatch.task_id,
      decision: 'allow',
      reason: 'looks fine',
      worker: WORKER,
      coordinator: 'term_coord_1',
      summary: {
        title: 'Post a message',
        tool: 'mcp__chat__send',
        detail: '{"channel":"team","text":"done"}',
        reason: null
      }
    })
  })

  it("applies a person's allow without asking the hook", async () => {
    const { dispatch, answer, runtime } = setup()
    const run = installRunner({
      kind: 'deny',
      pluginKey: 'policy',
      reason: 'chat posts wait for a person'
    })

    const receipt = await answerWorkerApproval(
      { dispatch: dispatch.id, prompt: APPROVAL_ID, decision: 'allow' },
      { runtime },
      { answeredBy: 'person', reason: null }
    )

    expect(run).not.toHaveBeenCalled()
    expect(answer).toHaveBeenCalledOnce()
    expect(receipt).toMatchObject({ approvalId: APPROVAL_ID, decision: 'allow', option: 'Yes' })
  })
})
