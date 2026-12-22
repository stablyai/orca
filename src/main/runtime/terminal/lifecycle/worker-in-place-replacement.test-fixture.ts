import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  type createRuntime,
  LEAF_ID,
  PANE_KEY,
  PTY_ID,
  TAB_ID,
  TERMINAL_HANDLE,
  WORKTREE_ID
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { registerBoundPty } from '../layout/bind-first-pane.test-fixture'
export const SESSION_ID = 'claude-session-1'

export function seedReadyWorker(
  db: OrchestrationDb,
  options: { agent?: 'claude' | 'codex'; retained?: boolean; presence?: 'working' | 'resting' } = {}
): string {
  const run = db.createRun({
    objective: 'replace in place',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coord:leaf_coord'
  })
  const task = db.createTask({ spec: 'work across restart', runId: run.id })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: { topology: 'current', agent: options.agent ?? 'claude' }
  })
  db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: TERMINAL_HANDLE,
    paneKey: PANE_KEY,
    processIncarnation: `${PTY_ID}:mailbox-incarnation`,
    worktreeId: WORKTREE_ID,
    setupState: 'not_applicable',
    effects: [],
    terminalOwnership: 'created'
  })
  db.markWorkerDispatchReady(dispatch.id)
  db.db
    .prepare(
      `UPDATE worker_terminal_resources
          SET resume_session = ?, release_state = ?
        WHERE owner_dispatch_id = ?`
    )
    .run(
      JSON.stringify({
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

export async function replacePaneWithNewProcess(
  runtime: OrcaRuntimeService,
  nextPtyId: string,
  nextIncarnationId: string,
  launchAgent: 'claude' | 'codex' = 'claude'
): Promise<void> {
  registerBoundPty(runtime, nextPtyId, WORKTREE_ID, null, {
    tabId: TAB_ID,
    leafId: LEAF_ID,
    incarnationId: nextIncarnationId,
    agentLaunchAuthority: {
      launchToken: `launch-${nextPtyId}`,
      launchAgent
    }
  })
  const graph = {
    tabs: [
      {
        tabId: TAB_ID,
        worktreeId: WORKTREE_ID,
        title: 'Claude',
        activeLeafId: LEAF_ID,
        layout: null
      }
    ],
    leaves: [
      {
        tabId: TAB_ID,
        worktreeId: WORKTREE_ID,
        leafId: LEAF_ID,
        paneRuntimeId: 1,
        ptyId: nextPtyId
      }
    ]
  }
  await runtime.syncWindowGraph(1, graph, { includeAgentSenders: false })
}

export function reportResumedAgent(
  runtime: Awaited<ReturnType<typeof createRuntime>>['runtime']
): void {
  runtime.restartResume.observePaneAgents([{ paneKey: PANE_KEY, sessionId: SESSION_ID }])
}
