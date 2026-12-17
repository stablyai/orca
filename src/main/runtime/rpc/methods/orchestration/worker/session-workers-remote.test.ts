import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { openRemoteRunLink } from '../../../../orchestration/db/remote-owned/remote-run-links'
import {
  recordRemoteStart,
  reserveRemotePlacement
} from '../../../../orchestration/db/remote-owned/remote-placements'
import { recordRemoteDispatchState } from '../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { recordRemoteDispatchProgress } from '../../../../orchestration/db/remote-owned/remote-dispatch-progress'
import { readWorkerDock } from '../../../../orchestration/dock/worker-dock-read'
import { readSessionWorkers, type SessionWorkersRuntime } from './session-workers-method'

const CHAT = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
const PARTY = `orca_session_id:${CHAT}`
const SERVER = {
  environmentId: 'env_server',
  name: 'Build Box',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}
const REMOTE_TASK = 'task_0123456789ab'
const REMOTE_DISPATCH = 'ctx_remote000001'

describe('a chat’s workers on a paired server', () => {
  let db: OrchestrationDb
  let runId: string
  let link: ReturnType<typeof openRemoteRunLink>
  let localDispatchId: string

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'Coordinate work',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    runId = run.id
    const localTask = db.createTask({ runId, spec: 'Local work' })
    localDispatchId = db.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: CHAT },
      maxDepth: 10,
      taskId: localTask.id,
      startOptions: { agent: 'codex' }
    }).dispatch.id
    link = openRemoteRunLink(db, runId, SERVER)
    reserveRemotePlacement(db, {
      link,
      taskId: REMOTE_TASK,
      requestKey: 'key',
      create: { spec: 'Remote work' },
      creator: { kind: 'session', orcaSessionId: CHAT }
    })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId: REMOTE_TASK,
      dispatchId: REMOTE_DISPATCH,
      requestKey: 'key',
      agent: 'claude',
      worktreeId: 'repo::/server/child'
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    db.close()
  })

  function runtime(): SessionWorkersRuntime {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local reads need only empty host evidence.
    return {
      getOrchestrationDb: () => db,
      getOrchestrationFleetAgentStatusSnapshot: () => [],
      ensureStructuredAgentSessionHost: async () => {},
      getAgentStatusSnapshotFn: () => [],
      resolveOrchestrationWorkerServer: async () => {
        throw new Error('unreachable')
      },
      callOrchestrationWorkerServer: async () => {
        throw new Error('unreachable')
      }
    } as unknown as SessionWorkersRuntime
  }

  it('lists paired-server Dispatches beside local ones, newest first, within the limit', () => {
    db.db
      .prepare('UPDATE dispatch_contexts SET created_at = ? WHERE id = ?')
      .run('2026-12-01 00:00:00', localDispatchId)
    db.db
      .prepare('UPDATE remote_dispatches SET created_at = ? WHERE dispatch_id = ?')
      .run('2026-12-15 00:00:00', REMOTE_DISPATCH)

    expect(db.listDispatchIdsCreatedBySession(CHAT, 50)).toEqual([REMOTE_DISPATCH, localDispatchId])
    expect(db.listDispatchIdsCreatedBySession(CHAT, 1)).toEqual([REMOTE_DISPATCH])
  })

  it('sessionWorkers returns the paired-server Dispatch as a remote worker with the server state', async () => {
    recordRemoteDispatchState(db, REMOTE_DISPATCH, {
      status: 'dispatched',
      worker_state: 'ready',
      last_failure: null,
      agent: 'claude'
    })
    recordRemoteDispatchProgress(
      db,
      link,
      { id: REMOTE_DISPATCH, taskId: REMOTE_TASK },
      { note: 'Compiling', updatedAt: '2026-12-15T00:00:00.000Z' }
    )

    const workers = await readSessionWorkers(runtime(), CHAT)
    expect(workers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          dispatchId: REMOTE_DISPATCH,
          taskId: REMOTE_TASK,
          runId,
          title: 'Remote work',
          agent: 'claude',
          state: 'working',
          liveness: 'unverifiable',
          host: 'remote',
          hostEnvironmentId: 'env_server',
          worktreeId: 'repo::/server/child',
          progressNote: 'Compiling',
          progressUpdatedAt: Date.parse('2026-12-15T00:00:00.000Z')
        })
      ])
    )
    expect(workers.some((worker) => worker.dispatchId === localDispatchId)).toBe(true)
  })

  it('workerDockRead includes the paired-server Dispatch in its current roster', () => {
    recordRemoteDispatchState(db, REMOTE_DISPATCH, {
      status: 'dispatched',
      worker_state: 'ready',
      last_failure: null,
      agent: 'claude'
    })
    recordRemoteDispatchProgress(
      db,
      link,
      { id: REMOTE_DISPATCH, taskId: REMOTE_TASK },
      { note: 'Compiling', updatedAt: '2026-12-15T00:00:00.000Z' }
    )

    const snapshot = readWorkerDock(db, { party: PARTY, direction: 'around', currentOnly: true })
    expect(snapshot.identities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          dispatchId: REMOTE_DISPATCH,
          state: 'running',
          ownerActionsAvailable: false
        })
      ])
    )
    expect(snapshot.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          dispatchId: REMOTE_DISPATCH,
          source: CHAT,
          title: 'Remote work',
          agent: 'claude',
          state: 'running',
          progressNote: 'Compiling',
          stoppable: false,
          ownerActionsAvailable: false
        })
      ])
    )
  })

  it('wakes the creating chat’s worker feed when a paired-server Dispatch changes', async () => {
    const noticed: string[] = []
    db.sessionWorkersListener = (sessionId) => noticed.push(sessionId)
    recordRemoteDispatchState(db, REMOTE_DISPATCH, {
      status: 'dispatched',
      worker_state: 'ready',
      last_failure: null,
      agent: 'claude'
    })
    await Promise.resolve()
    expect(noticed).toEqual([CHAT])
  })
})
