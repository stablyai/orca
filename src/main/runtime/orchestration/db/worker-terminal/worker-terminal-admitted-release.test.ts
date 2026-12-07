import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import '../contract-constants'
import '../messages/mailbox-routing-page'
import '../dispatch-row-writer'
import '../attempt-outcome-projection'
import { bumpWorkerTerminalReleaseAttempt } from './worker-terminal-release-attempt'

const PANE_LEAF = '11111111-1111-4111-8111-111111111111'
const output = {
  kind: 'terminal_tail',
  content: '{"version":3,"fallbackReason":"session_not_reported"}',
  archiveSource: 'terminal',
  archiveStatus: 'unavailable'
} as const

describe('the keep-open revision a release was admitted at', () => {
  let db: OrchestrationDb

  afterEach(() => db.close())

  function workerRow(releaseState: 'requested' | 'releasing') {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'admitted release',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: `tab_coord:${PANE_LEAF}`
    })
    const task = db.createTask({ spec: 'work', runId: run.id })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {}
    })
    const resourceId = 'resource_worker'
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources
           (id, origin_dispatch_id, owner_dispatch_id, terminal_handle, ownership_state, release_state)
         VALUES (?, ?, ?, 'term_worker', 'owned', ?)`
      )
      .run(resourceId, dispatch.id, dispatch.id, releaseState)
    const commit = (expectedAttempt: number, dispatchId = dispatch.id) =>
      db.commitAdmittedWorkerTerminalRelease({ dispatchId, resourceId, ...output, expectedAttempt })
    return { dispatchId: dispatch.id, resourceId, commit }
  }

  it('commits a request admitted at revision 0 when no revision row exists', () => {
    const { dispatchId, resourceId, commit } = workerRow('requested')

    expect(commit(0)).toMatchObject({
      outcome: 'committed',
      resource: { release_state: 'releasing', archive_source: 'terminal' }
    })
    expect(db.getWorkerTerminalArchive(dispatchId)?.resource_id).toBe(resourceId)
  })

  it.each(['requested', 'releasing'] as const)(
    'refuses a %s row once a keep-open moved the revision, and changes nothing',
    (releaseState) => {
      const { dispatchId, resourceId, commit } = workerRow(releaseState)
      bumpWorkerTerminalReleaseAttempt(db, resourceId)
      const before = db.getWorkerTerminalResource(resourceId)

      expect(commit(0)).toEqual({ outcome: 'refused', resource: before })
      expect(db.getWorkerTerminalArchive(dispatchId)).toBeUndefined()
    }
  )

  it('refuses a nonzero expectation with no revision row, and another owner, and keeps an existing archive', () => {
    const { dispatchId, resourceId, commit } = workerRow('requested')
    db.storeWorkerTerminalArchive({
      dispatchId,
      resourceId,
      kind: 'terminal_tail',
      content: 'kept'
    })
    const archive = db.getWorkerTerminalArchive(dispatchId)
    const before = db.getWorkerTerminalResource(resourceId)

    expect(commit(1)).toEqual({ outcome: 'refused', resource: before })
    expect(commit(0, 'another_dispatch')).toEqual({ outcome: 'refused', resource: before })
    expect(db.getWorkerTerminalArchive(dispatchId)).toEqual(archive)
  })

  it('tells a releasing retry at the admitted revision from a refusal', () => {
    const { resourceId, commit } = workerRow('releasing')
    bumpWorkerTerminalReleaseAttempt(db, resourceId)
    const before = db.getWorkerTerminalResource(resourceId)

    expect(commit(1)).toEqual({ outcome: 'retry_releasing', resource: before })
    expect(commit(1, 'another_dispatch')).toEqual({ outcome: 'refused', resource: before })
  })

  it('leaves the unfenced commit as it was: it ignores the revision', () => {
    const { dispatchId, resourceId } = workerRow('requested')
    bumpWorkerTerminalReleaseAttempt(db, resourceId)

    expect(
      db.commitWorkerTerminalArchiveForRelease({ dispatchId, resourceId, ...output }).release_state
    ).toBe('releasing')
  })

  it('charges a recovery attempt only while the expected revision holds', () => {
    const { dispatchId, resourceId } = workerRow('requested')
    const count = () => db.getWorkerTerminalResource(resourceId)?.recovery_attempt_count

    db.recordWorkerTerminalRecoveryAttempt(resourceId, dispatchId, 0)
    expect(count()).toBe(1)
    bumpWorkerTerminalReleaseAttempt(db, resourceId)
    db.recordWorkerTerminalRecoveryAttempt(resourceId, dispatchId, 0)
    expect(count()).toBe(1)
    db.recordWorkerTerminalRecoveryAttempt(resourceId, 'another_dispatch', 1)
    expect(count()).toBe(1)
    db.recordWorkerTerminalRecoveryAttempt(resourceId, dispatchId, 1)
    expect(count()).toBe(2)
    db.recordWorkerTerminalRecoveryAttempt(resourceId, dispatchId)
    expect(count()).toBe(3)
  })
})
