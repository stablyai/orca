import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import '../contract-constants'
import '../messages/mailbox-routing-page'
import '../dispatch-row-writer'
import '../attempt-outcome-projection'
import { observeWorker } from '../../workers/turn-stops/worker-presence-report'

describe('hasOpenHelperDispatch pane-leaf matching', () => {
  let db: OrchestrationDb
  let runId: string

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    runId = db.createRun({
      objective: 'moved pane remote helper lookup',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_coord:11111111-1111-4111-8111-111111111111'
    }).id
  })

  afterEach(() => {
    db.close()
  })

  function attachRemoteWorker(dispatchId: string, paneKey: string): string {
    const taskId = db.createTask({ spec: `remote ${dispatchId}`, runId }).id
    db.createRemoteDispatchAttachment({
      dispatchId,
      taskId,
      homePeerFingerprint: 'peer_home',
      protocolVersion: 1,
      runtimeEpoch: 'epoch_1',
      mutationReceipt: {
        callerFingerprint: 'peer_home',
        requestId: `req_${dispatchId}`,
        method: 'attach',
        payloadHash: `hash_${dispatchId}`
      }
    })
    db.prepareRemoteAttachmentAuthority({
      dispatchId,
      terminalHandle: `term_${dispatchId}`,
      paneKey,
      processIncarnation: `proc_${dispatchId}`,
      worktreeId: 'repo::/w',
      effects: [],
      setupState: 'not_applicable'
    })
    return taskId
  }

  it('finds a remote worker’s open remote child after its pane moves tabs and suppresses quiet-stop escalation', () => {
    const leaf = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const remoteParentId = 'ctx_remote_moved_parent'
    const remoteParentTask = attachRemoteWorker(remoteParentId, `tab_before:${leaf}`)

    const childTask = db.createTask({ spec: 'remote child after move', runId }).id
    db.db
      .prepare(
        `INSERT INTO remote_dispatches (
           dispatch_id, conversation_id, run_id, environment_id, task_id, status,
           task_settled_here, creator_pane_key
         ) VALUES (?, 'conv_moved', ?, 'env_1', ?, 'dispatched', 0, ?)`
      )
      .run('ctx_remote_child_moved', runId, childTask, `tab_after:${leaf}`)

    expect(db.hasOpenHelperDispatch(remoteParentId)).toBe(true)

    const remoteTarget = {
      kind: 'remote' as const,
      attachment: { dispatch_id: remoteParentId, task_id: remoteParentTask }
    }
    const deps = { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
    expect(
      observeWorker(
        db,
        remoteTarget,
        {
          presence: 'at-rest',
          fence: 'remote-moved-waiting',
          legacyStopKey: 'remote-moved-waiting',
          rest: {
            from: `term_${remoteParentId}`,
            reason: 'finished',
            lastOutput: 'Waiting on child.'
          }
        },
        deps
      )
    ).toBe(false)

    // Settling the moved-pane child allows the quiet stop to escalate normally.
    db.db
      .prepare("UPDATE remote_dispatches SET status = 'completed' WHERE dispatch_id = ?")
      .run('ctx_remote_child_moved')
    expect(db.hasOpenHelperDispatch(remoteParentId)).toBe(false)
  })

  it('keeps legacy unparseable pane keys exact and ignores unrelated pane leaves', () => {
    const legacyParentId = 'ctx_remote_legacy_parent'
    attachRemoteWorker(legacyParentId, 'tab_before:42')

    const childTask = db.createTask({ spec: 'remote child legacy', runId }).id
    db.db
      .prepare(
        `INSERT INTO remote_dispatches (
           dispatch_id, conversation_id, run_id, environment_id, task_id, status,
           task_settled_here, creator_pane_key
         ) VALUES (?, 'conv_legacy', ?, 'env_1', ?, 'dispatched', 0, ?)`
      )
      .run('ctx_remote_child_legacy', runId, childTask, 'tab_after:42')
    expect(db.hasOpenHelperDispatch(legacyParentId)).toBe(false)

    const uuidParentId = 'ctx_remote_uuid_parent'
    attachRemoteWorker(uuidParentId, 'tab_before:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
    db.db
      .prepare(
        `INSERT INTO remote_dispatches (
           dispatch_id, conversation_id, run_id, environment_id, task_id, status,
           task_settled_here, creator_pane_key
         ) VALUES (?, 'conv_other', ?, 'env_1', ?, 'dispatched', 0, ?)`
      )
      .run(
        'ctx_remote_child_other_leaf',
        runId,
        childTask,
        'tab_after:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
      )
    expect(db.hasOpenHelperDispatch(uuidParentId)).toBe(false)
  })
})
