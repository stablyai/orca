import { afterEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { recordRemoteStart, reserveRemotePlacement } from '../../db/remote-owned/remote-placements'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { openRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import { remoteWorkerShow, withRemoteWorkerRows } from './remote-owned-reads'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_paired',
  name: 'M4Air',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}
const CHAT = testOrcaSessionId('paired-reads-chat')

describe('remote-owned worker-show and worker-list live modelWait projection', () => {
  let db: OrchestrationDb | undefined

  afterEach(() => {
    db?.close()
    db = undefined
  })

  function seedRemoteWorker() {
    db = new OrchestrationDb(':memory:')
    const runId = db.createRun({
      objective: 'paired work',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    }).id
    const link = openRemoteRunLink(db, runId, SERVER)
    reserveRemotePlacement(db, {
      link,
      taskId: 'task_paired000001',
      requestKey: 'req_1',
      create: { spec: 'work on paired host' },
      creator: { kind: 'session', orcaSessionId: CHAT }
    })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId: 'task_paired000001',
      dispatchId: 'ctx_paired000001',
      requestKey: 'req_1',
      peerRunId: 'run_peer_1'
    })
    return { db, runId, record: getRemoteDispatch(db, 'ctx_paired000001')! }
  }

  function makeRuntime(
    store: OrchestrationDb,
    callServer: ReturnType<typeof vi.fn>
  ): OrcaRuntimeService {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: remote-owned reads use only the members below.
    return {
      getOrchestrationDb: () => store,
      resolveOrchestrationWorkerServer: async () => SERVER,
      callOrchestrationWorkerServer: callServer,
      getPeerServerAnswerStatus: () => ({ answeredAt: Date.parse('2026-11-30T19:12:00.000Z') }),
      readMachineName: () => 'home',
      getRuntimeId: () => 'runtime_home',
      notifyMessageArrived: () => {}
    } as unknown as OrcaRuntimeService
  }

  it('projects stage.modelWait on worker-show and worker-list from the owning host', async () => {
    const { db: store, runId, record } = seedRemoteWorker()
    const since = Date.parse('2026-11-30T19:00:00.000Z')
    const remoteProjection = {
      dispatchId: 'ctx_paired000001',
      runId: 'run_peer_1',
      host: { kind: 'local', id: 'local' },
      liveness: { verdict: 'live' },
      stage: { activity: 'working', modelWait: { since } },
      nextAction: { kind: 'none', argv: [] }
    }
    const callServer = vi.fn(async (_envId: string, method: string) => {
      if (method === 'orchestration.workerShow') {
        return { projection: remoteProjection }
      }
      if (method === 'orchestration.workerList') {
        return {
          workers: [{ dispatchId: 'ctx_paired000001', projection: remoteProjection }]
        }
      }
      throw new Error(`unexpected method ${method}`)
    })
    const runtime = makeRuntime(store, callServer)

    const shown = await remoteWorkerShow(runtime, record)
    expect(shown.projection).toMatchObject({
      runId,
      host: { kind: 'remote', id: 'M4Air' },
      liveness: { verdict: 'live' },
      stage: { activity: 'working', modelWait: { since } }
    })

    const listed = await withRemoteWorkerRows(
      runtime,
      { run: runId },
      { workers: [], page: { total: 0 } },
      50
    )
    expect(listed.workers).toHaveLength(1)
    expect(listed.workers[0]).toMatchObject({
      dispatchId: 'ctx_paired000001',
      projection: {
        runId,
        host: { kind: 'remote', id: 'M4Air' },
        liveness: { verdict: 'live' },
        stage: { activity: 'working', modelWait: { since } }
      }
    })
  })

  it('falls back cleanly when the owning host is unreachable', async () => {
    const { db: store, runId, record } = seedRemoteWorker()
    const callServer = vi.fn(async () => {
      throw new Error('server asleep')
    })
    const runtime = makeRuntime(store, callServer)

    const shown = await remoteWorkerShow(runtime, record)
    expect(shown.projection).toBeNull()

    const listed = await withRemoteWorkerRows(
      runtime,
      { run: runId },
      { workers: [], page: { total: 0 } },
      50
    )
    expect(listed.workers).toHaveLength(1)
    expect(listed.workers[0]).not.toHaveProperty('projection')
  })
})
