import { expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { WorkerAutoReleaseActivity } from '../../terminal-authority/release/worker-auto-release-activity'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'

function settledChat(db: OrchestrationDb) {
  const run = db.createRun({
    objective: 'retry',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const task = db.createTask({ runId: run.id, spec: 'work' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: {}
  })
  const resource = db.createWorkerTerminalResourceStatement({
    dispatchId: dispatch.id,
    worktreeId: 'wt',
    terminalHandle: mintStructuredWorkerHandle(),
    paneKey: mintStructuredWorkerPaneKey('chat'),
    processIncarnation: structuredWorkerProcessIncarnation('chat'),
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    ownership: 'owned'
  })
  db.db
    .prepare(
      "UPDATE worker_dispatches SET state = 'succeeded', stage = 'settled' WHERE dispatch_id = ?"
    )
    .run(dispatch.id)
  db.armWorkerTerminalAutoReleaseStatement(dispatch.id, 1_000_000)
  return resource
}

it.each(['turn', 'deadline', 'close'] as const)(
  'closes a chat that worked again at its %s and never reported a rest',
  (phase) => {
    const db = new OrchestrationDb(':memory:')
    try {
      const row = settledChat(db)
      const archive = () =>
        db.commitWorkerTerminalArchiveForRelease({
          resourceId: row.id,
          dispatchId: row.owner_dispatch_id,
          kind: 'structured_journal',
          content: 'output',
          archiveSource: 'transcript',
          archiveStatus: 'captured'
        })
      expect(db.nextWorkerTerminalAutoReleaseAtMs()).toBe(1_120_000)
      if (phase === 'turn') {
        new WorkerAutoReleaseActivity(() => db).observeChat({
          sessionId: 'chat',
          status: 'working'
        })
      } else if (phase === 'deadline') {
        expect(db.claimDueWorkerTerminalAutoReleases(1_120_000, () => true)).toBe(0)
      } else {
        expect(db.claimDueWorkerTerminalAutoReleases(1_120_000)).toBe(1)
        archive()
        expect(db.admitWorkerChatReleaseClose(row.id, () => true)).toBe(false)
      }
      const closeState = () => db.getWorkerAutoCloseState(row.pane_key!)
      const working = { kept: false, closesAt: null }
      expect(closeState()).toEqual(working)

      const recheck = db.nextWorkerTerminalAutoReleaseAtMs()!
      expect(db.claimDueWorkerTerminalAutoReleases(recheck, () => true)).toBe(0)
      expect(closeState()).toEqual(working)
      expect(db.nextWorkerTerminalAutoReleaseAtMs()).toBe(recheck + 120_000)

      // Found at rest: a full visible countdown, then the close.
      expect(db.claimDueWorkerTerminalAutoReleases(recheck + 120_000, () => false)).toBe(0)
      expect(db.nextWorkerTerminalAutoReleaseAtMs()).toBe(recheck + 240_000)
      expect(closeState()).not.toEqual(working)
      expect(db.claimDueWorkerTerminalAutoReleases(recheck + 240_000, () => false)).toBe(1)
      archive()
      expect(db.admitWorkerChatReleaseClose(row.id, () => false)).toBe(true)
      expect(db.settleWorkerTerminalRelease(row.id, row.owner_dispatch_id).release_state).toBe(
        'released'
      )
    } finally {
      db.close()
    }
  }
)

it('lets Keep open end the recheck of a working chat', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const row = settledChat(db)
    db.claimDueWorkerTerminalAutoReleases(1_120_000, () => true)
    expect(db.keepWorkerTerminalOpen(row.pane_key!)).toBe(1)
    expect(db.nextWorkerTerminalAutoReleaseAtMs()).toBeNull()
    expect(db.claimDueWorkerTerminalAutoReleases(Date.now() + 600_000)).toBe(0)
    expect(db.getWorkerTerminalResource(row.id)?.retained_reason).toBe('user_kept')
  } finally {
    db.close()
  }
})
