import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  PANE_KEY,
  PTY_ID,
  TERMINAL_HANDLE,
  WORKTREE_ID
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
export const SESSION_ID = 'claude-session-1'

export function seedReadyWorker(
  db: OrchestrationDb,
  options: {
    agent?: 'claude' | 'codex'
    retained?: boolean
    presence?: 'working' | 'resting'
    /** `worker-start --terminal`: its conversation is older than its Task, so nothing saved it yet. */
    alreadyOpen?: boolean
  } = {}
): string {
  const run = db.runs.createRun({
    objective: 'replace in place',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coord:leaf_coord'
  })
  const task = db.tasks.createTask({ spec: 'work across restart', runId: run.id })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: { topology: 'current', agent: options.agent ?? 'claude' }
  })
  db.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: TERMINAL_HANDLE,
    paneKey: PANE_KEY,
    processIncarnation: `${PTY_ID}:mailbox-incarnation`,
    worktreeId: WORKTREE_ID,
    setupState: 'not_applicable',
    effects: [],
    terminalOwnership: options.alreadyOpen ? 'external' : 'created'
  })
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  db.db
    .prepare(
      `UPDATE worker_terminal_resources
          SET resume_session = ?, release_state = ?
        WHERE owner_dispatch_id = ?`
    )
    .run(
      options.alreadyOpen
        ? null
        : JSON.stringify({
            agent: options.agent ?? 'claude',
            providerSession: { key: 'session_id', id: SESSION_ID },
            connectionId: null
          }),
      options.retained ? 'retained' : 'not_requested',
      dispatch.id
    )
  db.db
    .prepare('INSERT INTO worker_presence (dispatch_id, presence, generation) VALUES (?, ?, 1)')
    .run(dispatch.id, options.presence ?? 'resting')
  return dispatch.id
}
