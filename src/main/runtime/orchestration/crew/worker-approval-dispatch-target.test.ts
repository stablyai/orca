import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  OrchestrationWorkerApprovalEntry,
  OrchestrationWorkerApprovalsFrame
} from '../../../../shared/orchestration/orchestration-crew'
import type { WorkerApprovalPayload } from '../../../../shared/orchestration/approvals/worker-approval-payload'
import { OrchestrationDb } from '../db/orchestration-db'
import { RuntimeOrchestrationSenderNames } from '../mailbox/senders/runtime-orchestration-sender-names'
import { approvalReportId } from '../workers/approvals/worker-approval-report'
import { CrewChanges } from './crew-changes'
import { subscribeOrchestrationWorkerApprovals } from './runtime-crew-read-model'

const coordinatorSession = '11111111-1111-4111-8111-111111111111'
const coordinatorParty = `orca_session_id:${coordinatorSession}`

let db: OrchestrationDb

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})

afterEach(() => {
  db.close()
})

function seedWorkerApproval(options: {
  spec: string
  approvalId: string
  savedHandle: string
  savedPaneKey: string | null
  federatedHost?: string
}) {
  const task = db.createTask({ runId: 'run_legacy_local', spec: options.spec })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  db.db
    .prepare(
      'UPDATE dispatch_contexts SET creator_orca_session_id = ?, assignee_handle = ?, assignee_pane_key = ? WHERE id = ?'
    )
    .run(coordinatorSession, options.savedHandle, options.savedPaneKey, dispatch.id)
  if (options.federatedHost) {
    db.db
      .prepare(
        `INSERT INTO federated_dispatches (dispatch_id, environment_id, environment_name, peer_fingerprint)
         VALUES (?, ?, ?, ?)`
      )
      .run(dispatch.id, 'env_remote_1', options.federatedHost, 'fp_remote_1')
  }
  const approval: WorkerApprovalPayload = {
    v: 1,
    approvalId: options.approvalId,
    state: 'open',
    worker: { handle: options.savedHandle, dispatchId: dispatch.id, taskId: task.id },
    summary: { title: 'Run shell command', detail: 'echo ok', reason: null },
    allowedActions: ['allow', 'deny']
  }
  db.db
    .prepare(
      `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, payload)
       VALUES (?, 'run_legacy_local', ?, ?, 'Approval needed', 'Allow?', 'escalation', ?)`
    )
    .run(
      approvalReportId(dispatch.id, options.approvalId, 'open'),
      `dispatch:${dispatch.id}`,
      coordinatorParty,
      JSON.stringify({ approval })
    )
  return dispatch.id
}

describe('subscribeOrchestrationWorkerApprovals dispatch targets', () => {
  it('opens replaced/exited terminal workers via dispatch, omits federated openTarget, and never calls getTerminalPaneKey', () => {
    const localDispatchId = seedWorkerApproval({
      spec: 'Run tests in terminal',
      approvalId: 'apr_local_1',
      savedHandle: 'term_old_replaced',
      savedPaneKey: 'tab-1:leaf-1'
    })
    const remoteDispatchId = seedWorkerApproval({
      spec: 'Build on remote host',
      approvalId: 'apr_remote_1',
      savedHandle: 'term_remote_1',
      savedPaneKey: null,
      federatedHost: 'remote-box'
    })

    const getTerminalPaneKey = vi.fn<() => string | null>(() => 'tab-1:leaf-1')
    const orchestrationSenderNames = new RuntimeOrchestrationSenderNames({
      getDb: () => db,
      getHandleRecord: () => undefined,
      getPtyAgents: () => undefined,
      getTerminalPaneKey,
      getWorkspaceSession: () => null,
      getStore: () => null,
      getAgentStatusSnapshotForPane: () => undefined,
      getTrackedTitle: () => null
    })
    const orchestrationDbChanges = new CrewChanges()
    const runtime = {
      getCrewReadModelHost: () => ({
        getOrchestrationDb: () => db,
        runtimeId: 'rt_test_1',
        orchestrationDbChanges,
        orchestrationSenderNames
      })
    }

    const frames: OrchestrationWorkerApprovalsFrame[] = []
    const stop = subscribeOrchestrationWorkerApprovals(runtime, coordinatorParty, (frame) =>
      frames.push(frame)
    )
    stop()

    const entries: OrchestrationWorkerApprovalEntry[] = frames.flatMap((frame) =>
      frame.type === 'approval' ? [frame.entry] : []
    )
    expect(entries).toHaveLength(2)

    const localEntry = entries.find((entry) => entry.approval.approvalId === 'apr_local_1')
    expect(localEntry?.worker.openTarget).toEqual({
      kind: 'dispatch',
      address: `dispatch:${localDispatchId}`
    })
    expect(localEntry?.worker.label).toBe('Run tests in terminal')

    const remoteEntry = entries.find((entry) => entry.approval.approvalId === 'apr_remote_1')
    expect(remoteEntry?.worker.openTarget).toBeUndefined()
    expect(remoteEntry?.worker.hostLabel).toBe('remote-box')
    expect(remoteEntry?.approval.worker.dispatchId).toBe(remoteDispatchId)

    expect(getTerminalPaneKey).not.toHaveBeenCalled()
  })
})
