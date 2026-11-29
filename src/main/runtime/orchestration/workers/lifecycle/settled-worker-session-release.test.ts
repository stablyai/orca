import { afterEach, describe, expect, it, vi } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { reconcileLifecycleMessage } from './lifecycle-reconciliation'
import { WorkerAutoReleaseActivity } from '../../terminal-authority/release/worker-auto-release-activity'
import {
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'

describe('settled structured worker idle session release', () => {
  let db: OrchestrationDb | undefined

  afterEach(() => {
    setStructuredAgentSessionHost(null)
    structuredWorkerIdentities.clear()
    db?.close()
    db = undefined
  })

  function setupStructuredWorker(
    database: OrchestrationDb,
    sessionId: string,
    extraPendingTask = false
  ) {
    const task = database.createTask({ runId: 'run_legacy_local', spec: 'work' })
    const started = database.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {}
    })
    const paneKey = `tab_${sessionId}:11111111-1111-1111-8111-111111111111`
    const handle = `sw_${sessionId}`
    const incarnation = structuredWorkerProcessIncarnation(sessionId)
    database.prepareStartingWorkerAuthority({
      dispatchId: started.dispatch.id,
      handle,
      paneKey,
      processIncarnation: incarnation,
      hostScope: JSON.stringify({ kind: 'local', hostId: LOCAL_EXECUTION_HOST_ID }),
      terminalOwnership: 'created',
      worktreeId: 'repo::worktree',
      setupState: 'not_applicable',
      effects: []
    })
    database.markWorkerDispatchReady(started.dispatch.id)
    structuredWorkerIdentities.register({
      handle,
      sessionId,
      agent: 'codex',
      paneKey,
      processIncarnation: incarnation,
      worktreeId: 'repo::worktree',
      hostScope: { kind: 'local', hostId: LOCAL_EXECUTION_HOST_ID }
    })
    if (extraPendingTask) {
      const task2 = database.createTask({ runId: 'run_legacy_local', spec: 'follow-up' })
      const started2 = database.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: Number.MAX_SAFE_INTEGER,
        taskId: task2.id,
        startOptions: {}
      })
      database.db
        .prepare('UPDATE dispatch_contexts SET process_incarnation = ? WHERE id = ?')
        .run(incarnation, started2.dispatch.id)
    }
    return { task, dispatchId: started.dispatch.id, handle, paneKey, incarnation }
  }

  function installMockHost(releaseIdleSession = vi.fn(async () => {})) {
    const mockHost = {
      deps: {
        store: {
          getConversation: () => null,
          listConversations: () => [],
          getVisibleSessionTabIndex: () => ({ present: false, sessionIds: [] })
        }
      },
      releaseIdleSession
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double only exercises store reads and releaseIdleSession.
    setStructuredAgentSessionHost(mockHost as unknown as StructuredAgentSessionHost)
    return releaseIdleSession
  }

  it('calls releaseIdleSession when worker_done settles and no open dispatch remains', () => {
    db = new OrchestrationDb(':memory:')
    const releaseIdleSession = installMockHost()

    const { task, dispatchId, handle, paneKey } = setupStructuredWorker(db, 'worker-sess-1')
    const msg = db.insertMessage({
      runId: 'run_legacy_local',
      from: handle,
      to: 'term_coordinator',
      subject: 'Done',
      type: 'worker_done',
      payload: JSON.stringify({ taskId: task.id, dispatchId, outcome: 'succeeded' }),
      senderPaneKey: paneKey
    })

    expect(reconcileLifecycleMessage(db, msg).action).toBe('completed')
    expect(releaseIdleSession).toHaveBeenCalledTimes(1)
    expect(releaseIdleSession).toHaveBeenCalledWith('worker-sess-1')
  })

  it('does not call releaseIdleSession when the structured worker still owes another dispatch', () => {
    db = new OrchestrationDb(':memory:')
    const releaseIdleSession = installMockHost()

    const { task, dispatchId, handle, paneKey } = setupStructuredWorker(db, 'worker-sess-2', true)
    const msg = db.insertMessage({
      runId: 'run_legacy_local',
      from: handle,
      to: 'term_coordinator',
      subject: 'Done first',
      type: 'worker_done',
      payload: JSON.stringify({ taskId: task.id, dispatchId, outcome: 'succeeded' }),
      senderPaneKey: paneKey
    })

    expect(reconcileLifecycleMessage(db, msg).action).toBe('completed')
    expect(releaseIdleSession).not.toHaveBeenCalled()
  })

  it('releases settled worker when its turn finishes after worker_done (working -> idle)', () => {
    db = new OrchestrationDb(':memory:')
    const releaseIdleSession = installMockHost()

    const { task, dispatchId, handle, paneKey } = setupStructuredWorker(db, 'worker-sess-3')
    const activity = new WorkerAutoReleaseActivity(() => db ?? null)

    // Initial idle before starting a turn must not release.
    activity.observeChat({ sessionId: 'worker-sess-3', status: 'idle' })
    expect(releaseIdleSession).not.toHaveBeenCalled()

    // Worker enters turn, sends worker_done while mid-turn, then turn ends.
    activity.observeChat({ sessionId: 'worker-sess-3', status: 'working' })
    const msg = db.insertMessage({
      runId: 'run_legacy_local',
      from: handle,
      to: 'term_coordinator',
      subject: 'Failed cleanly',
      type: 'worker_done',
      payload: JSON.stringify({ taskId: task.id, dispatchId, outcome: 'failed' }),
      senderPaneKey: paneKey
    })
    expect(reconcileLifecycleMessage(db, msg).action).toBe('failed')
    expect(releaseIdleSession).toHaveBeenCalledTimes(1)

    activity.observeChat({ sessionId: 'worker-sess-3', status: 'idle' })
    expect(releaseIdleSession).toHaveBeenCalledTimes(2)
    expect(releaseIdleSession).toHaveBeenLastCalledWith('worker-sess-3')
  })

  it('no-ops safely when no structured host is installed or incarnation is not structured', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'work' })
    const started = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {}
    })
    const paneKey = 'tab_pty:11111111-1111-1111-8111-111111111111'
    db.prepareStartingWorkerAuthority({
      dispatchId: started.dispatch.id,
      handle: 'term_pty',
      paneKey,
      processIncarnation: 'pty:123',
      worktreeId: 'repo::worktree',
      setupState: 'not_applicable',
      effects: []
    })
    db.markWorkerDispatchReady(started.dispatch.id)
    const msg = db.insertMessage({
      runId: 'run_legacy_local',
      from: 'term_pty',
      to: 'term_coordinator',
      subject: 'Done',
      type: 'worker_done',
      payload: JSON.stringify({
        taskId: task.id,
        dispatchId: started.dispatch.id,
        outcome: 'succeeded'
      }),
      senderPaneKey: paneKey
    })
    expect(reconcileLifecycleMessage(db, msg).action).toBe('completed')
  })
})
