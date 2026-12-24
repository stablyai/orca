import { expect, it } from 'vitest'
import { WorkerAutoReleaseActivity } from '../../terminal-authority/release/worker-auto-release-activity'
import { OrchestrationDb } from '../orchestration-db'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'

function settledChat(db: OrchestrationDb, sessionId = 'chat') {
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
    paneKey: mintStructuredWorkerPaneKey(sessionId),
    processIncarnation: structuredWorkerProcessIncarnation(sessionId),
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

it.each(['deadline', 'close'] as const)(
  'retries a busy chat at %s without another status event',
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
      if (phase === 'deadline') {
        expect(db.claimDueWorkerTerminalAutoReleases(1_120_000, () => true)).toBe(0)
      } else {
        expect(db.claimDueWorkerTerminalAutoReleases(1_120_000)).toBe(1)
        archive()
        expect(db.admitWorkerChatReleaseClose(row.id, () => true)).toBe(false)
      }
      expect(db.getWorkerTerminalResource(row.id)?.release_state).toBe('not_requested')
      const retry = db.nextWorkerTerminalAutoReleaseAtMs()
      expect(retry).toBeGreaterThan(1_120_000)
      expect(db.claimDueWorkerTerminalAutoReleases(retry!, () => true)).toBe(0)
      expect(db.claimDueWorkerTerminalAutoReleases(retry! + 120_000, () => false)).toBe(1)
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

it('lets Keep open cancel a deferred chat release', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const row = settledChat(db)
    db.claimDueWorkerTerminalAutoReleases(1_120_000, () => true)
    expect(db.keepWorkerTerminalOpen(row.pane_key!)).toBe(1)
    expect(db.claimDueWorkerTerminalAutoReleases(1_240_000)).toBe(0)
    expect(db.getWorkerTerminalResource(row.id)?.retained_reason).toBe('user_kept')
  } finally {
    db.close()
  }
})

it.each(['working', 'attention'] as const)(
  'preserves a scheduled retry when a late %s summary is the last chat event',
  (status) => {
    const db = new OrchestrationDb(':memory:')
    try {
      const activity = new WorkerAutoReleaseActivity(() => db)
      const sessionId = `late-${status}`
      activity.observeChat({ sessionId, status: 'idle' })
      const row = settledChat(db, sessionId)
      expect(db.claimDueWorkerTerminalAutoReleases(1_120_000, () => true)).toBe(0)
      expect(db.nextWorkerTerminalAutoReleaseAtMs()).toBe(1_240_000)
      activity.observeChat({ sessionId, status })
      expect(db.claimDueWorkerTerminalAutoReleases(1_240_000, () => false)).toBe(1)
      expect(db.getWorkerTerminalResource(row.id)?.release_state).toBe('requested')
    } finally {
      db.close()
    }
  }
)
