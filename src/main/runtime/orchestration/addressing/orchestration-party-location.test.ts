import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import '../db/contract-constants'
import '../db/messages/mailbox-routing-page'
import '../db/dispatch-row-writer'
import '../db/attempt-outcome-projection'
import { locateOrchestrationParty } from './orchestration-party-location'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('locates a starting worker at its placed terminal before hand-over binds its assignee', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-party-location-'))
  dirs.push(dir)
  const db = new OrchestrationDb(join(dir, 'orchestration.db'))
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'slow start' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: {}
  })
  db.recordWorkerStage({
    dispatchId: dispatch.id,
    stage: 'terminal_readying',
    worktreeId: 'repo::worker',
    terminalHandle: 'term_starting'
  })
  const locate = () =>
    locateOrchestrationParty(`dispatch:${dispatch.id}`, {
      db,
      records: null,
      terminalPaneKey: (handle) => (handle === 'term_starting' ? 'tab_1:pane' : null),
      terminalHandleForPaneKey: () => null
    })
  expect(locate()).toEqual({ location: { kind: 'terminal', handle: 'term_starting' } })
  // A start that failed before hand-over never ran there, so the placed terminal no longer names it.
  db.failWorkerStart(dispatch.id, 'agent_readiness', 'never ready')
  expect(locate()).toEqual({ location: null })
  db.close()
})

it('routes federated chat and unlocated workers to their paired server while keeping remote terminals', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'paired worker' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {},
      federation: {
        environmentId: 'env_exact',
        environmentName: 'Same name',
        peerFingerprint: 'peer_exact',
        protocolVersion: 3
      }
    })
    const locate = () =>
      locateOrchestrationParty(`dispatch:${dispatch.id}`, {
        db,
        records: null,
        terminalPaneKey: () => 'local_same_name:pane',
        terminalHandleForPaneKey: () => null
      })

    for (const handle of [null, 'structworker_exact', 'orca_session_id:session-exact']) {
      db.db
        .prepare('UPDATE federated_dispatches SET remote_terminal_handle = ? WHERE dispatch_id = ?')
        .run(handle, dispatch.id)
      db.db
        .prepare('UPDATE worker_dispatches SET agent_terminal_handle = ? WHERE dispatch_id = ?')
        .run(handle, dispatch.id)
      expect(locate()).toEqual({
        location: null,
        pairedServer: 'env_exact',
        pairedServerFingerprint: 'peer_exact'
      })
    }

    db.db
      .prepare('UPDATE federated_dispatches SET remote_terminal_handle = ? WHERE dispatch_id = ?')
      .run('term_remote', dispatch.id)
    db.db
      .prepare('UPDATE worker_dispatches SET agent_terminal_handle = ? WHERE dispatch_id = ?')
      .run('term_remote', dispatch.id)
    expect(locate()).toEqual({
      location: {
        kind: 'terminal',
        handle: 'term_remote',
        environmentId: 'env_exact',
        peerFingerprint: 'peer_exact'
      }
    })
  } finally {
    db.close()
  }
})
