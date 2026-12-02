import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import '../contract-constants'
import '../messages/mailbox-routing-page'
import '../dispatch-row-writer'
import '../attempt-outcome-projection'
import { requestReplacedWorkerTerminalRelease } from './worker-terminal-follow-up-keep-open'

describe('a follow-up reopened in a new terminal (#54908)', () => {
  let db: OrchestrationDb
  let runId: string

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    runId = db.createRun({
      objective: 'keep',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    }).id
  })
  afterEach(() => db.close())

  const paneOf = (dispatchId: string) => `tab_${dispatchId}:leaf-${dispatchId}`

  /** A worker whose terminal this start created, settled with its report in. */
  function settledWorker(followUpOf?: string, keptOpen?: 'user_requested' | 'user_kept'): string {
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: db.createTask({ runId, spec: 'work' }).id,
      startOptions: {},
      followUpOf
    })
    db.recordCreatedWorkerTerminalCustody({
      dispatchId: dispatch.id,
      handle: `term_${dispatch.id}`,
      paneKey: paneOf(dispatch.id),
      processIncarnation: `pty-live:${dispatch.id}`,
      worktreeId: 'repo::/worktrees/child',
      keptOpen
    })
    db.db
      .prepare("UPDATE worker_dispatches SET state = 'succeeded' WHERE dispatch_id = ?")
      .run(dispatch.id)
    db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(dispatch.id)
    return dispatch.id
  }

  const keepOf = (dispatchId: string) => {
    const resource = db.getWorkerTerminalResourceByOwner(dispatchId)
    return [resource?.release_state, resource?.retained_reason]
  }

  it('keeps the earlier keep-open, unless it was explicitly released', () => {
    const coordinatorKept = settledWorker()
    db.retainWorkerTerminalResource(coordinatorKept)
    const userKept = settledWorker()
    db.keepWorkerTerminalOpen(paneOf(userKept))
    const coordinatorReleased = settledWorker()
    db.retainWorkerTerminalResource(coordinatorReleased)
    db.requestWorkerTerminalRelease(coordinatorReleased)
    const userAllowed = settledWorker()
    db.keepWorkerTerminalOpen(paneOf(userAllowed))
    db.allowWorkerTerminalAutoClose(paneOf(userAllowed), () => null)

    // Each earlier terminal is gone: the follow-up closes what is left of it, then reopens in a new one.
    const reopen = (earlier: string) =>
      settledWorker(earlier, requestReplacedWorkerTerminalRelease(db, earlier).keptOpen)
    expect(keepOf(reopen(coordinatorKept))).toEqual(['retained', 'user_requested'])
    expect(keepOf(coordinatorKept)).toEqual(['requested', null])
    expect(keepOf(reopen(userKept))).toEqual(['retained', 'user_kept'])
    expect(keepOf(reopen(coordinatorReleased))).toEqual(['not_requested', null])
    expect(keepOf(reopen(userAllowed))).toEqual(['not_requested', null])
  })
})
