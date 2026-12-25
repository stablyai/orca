// Incident (#58290) & live 1.4.296-hourly orchestration stall incident:
// 1. Batched worker reads (`tasks`, `worker_dispatches`, `attempt_observation_facts`,
//    `worker_terminal_resources`, `federated_dispatches`, `dispatchesCreatedByAny`) stay off the
//    runtime's main thread on the orchestration reader and survive the thread boundary.
// 2. `dispatchWorkerRows` compacts huge Task `spec`/`result` payloads on the reader thread so
//    MessagePort serialization stays bounded while preserving `title` and clipped `summary`.
// 3. `readDispatchFleetEvidence` drops unrelated `structuredHost` status rows while keeping
//    non-structured rows, structured workers' own panes, and chat assignees' `/clear` successors.
// 4. `resolveStructuredWorkerAuthority` memoizes per `StructuredWorkerReadContext` without double
//    `worker_terminal_resources` lookups on cold misses.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  countIo,
  expectIoAtScale,
  wrapIo
} from '../../../../../shared/testing/operation-count.test-support'
import { readWorkers } from '../../../../bots/bot-work-workers-read'
import type { BotWorkRuntime } from '../../../../bots/bot-work-runtime'
import { runtimeBotActivityHost } from '../../../../bots/bot-activity-host'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  readDispatchFleetEvidence,
  readDispatchWorkers,
  readSessionWorkers
} from '../../../rpc/methods/orchestration/worker/session-workers-method'
import {
  createStructuredWorkerReadContext,
  resolveStructuredWorkerAuthority
} from '../../terminal-authority/structured-sessions/structured-worker-authority'
import {
  mintStructuredWorkerHandle,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  ORCHESTRATION_SESSION_WORKERS_LIMIT,
  sessionWorkerIsRunning
} from '../../../../../shared/orchestration-session-workers'
import { DISPATCHES_CREATED_BY_ANY_SQL } from './dispatches-created-by-any-read'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { OrchestrationDb } from '../orchestration-db'
import { orchestrationReader } from '../reader-worker/orchestration-reader-client'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../reader-worker/orchestration-reader-entry'
import type { OrchestrationReaderRequest } from '../reader-worker/orchestration-reader-protocol'

const WORKER_RECORD_SQL =
  /\b(?:FROM|JOIN)\s+(?:tasks|worker_dispatches|attempt_observation_facts|worker_terminal_resources|federated_dispatches)\b/i

let db: OrchestrationDb
let dir: string
let filename: string
let readerReads: string[]
let readerResponseSizes: number[]
let mainWorkerRecordSql: string[]

function createWorkerChain(hops: number): string[] {
  const ids: string[] = []
  let prev: string | undefined
  for (let i = 0; i < hops; i += 1) {
    const task = db.createTask({ runId: 'run_legacy_local', spec: `Step ${i}`, taskTitle: `T${i}` })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 50,
      taskId: task.id,
      followUpOf: prev,
      startOptions: { agent: 'codex' }
    })
    db.failDispatch(dispatch.id, `exit ${i}`, { workerProcessExited: true })
    ids.push(dispatch.id)
    prev = dispatch.id
  }
  return ids
}

function createSessionWorker(
  session: OrcaSessionId,
  label: string,
  options: { open?: boolean; connector?: boolean } = {}
): string {
  const task = db.createTask({ runId: 'run_legacy_local', spec: label, taskTitle: label })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: {
      kind: 'session',
      orcaSessionId: session,
      ...(options.connector ? { turnSource: 'connector' as const } : {})
    },
    maxDepth: 50,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  if (options.open) {
    db.markWorkerDispatchReady(dispatch.id)
  } else {
    db.failDispatch(dispatch.id, `ended ${label}`, { workerProcessExited: true })
  }
  return dispatch.id
}

function createRuntime(): BotWorkRuntime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local failed workers with no terminals read only the DB and an empty status snapshot.
  return {
    getOrchestrationDb: () => db,
    getOrchestrationFleetAgentStatusSnapshot: () => []
  } as unknown as BotWorkRuntime
}

/** The thread boundary without the thread: the reader's own read-only connection and a structured clone. */
function watchReader(): void {
  const handleRead = wrapIo('rpc', handleOrchestrationRead)
  readerReads = []
  readerResponseSizes = []
  let id = 0
  vi.spyOn(orchestrationReader(), 'read').mockImplementation(async (_connection, read, args) => {
    readerReads.push(read)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `read` and `args` arrive as one correlated pair.
    const request = { id: (id += 1), path: filename, read, args } as OrchestrationReaderRequest
    const response = structuredClone(handleRead(structuredClone(request)))
    if (!response.ok) {
      throw new Error(response.error)
    }
    readerResponseSizes.push(
      JSON.stringify(response.value, (_key, value) =>
        value instanceof Map ? [...value.entries()] : value
      ).length
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader answers `read` with its own value type.
    return response.value as never
  })
}

function watchThreads(): void {
  watchReader()
  mainWorkerRecordSql = []
  const prepare = db.db.prepare.bind(db.db)
  vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
    if (WORKER_RECORD_SQL.test(sql)) {
      mainWorkerRecordSql.push(sql)
    }
    return prepare(sql)
  })
}

describe('dispatch worker reads stay off the runtime thread', () => {
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'orca-dispatch-worker-reads-'))
    filename = path.join(dir, 'orchestration.db')
    db = new OrchestrationDb(filename)
  })

  afterEach(() => {
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    closeOrchestrationReader()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it.each(['file', 'memory'])(
    'selects the newest 50 before filtering connector workers (%s)',
    async (mode) => {
      if (mode === 'memory') {
        db.close()
        db = new OrchestrationDb(':memory:')
      }
      const session = testOrcaSessionId('01950000-0000-7000-8000-000000000001')
      const ids = Array.from({ length: 51 }, (_, index) => {
        const [id] = createWorkerChain(1)
        db.db
          .prepare(
            'UPDATE dispatch_contexts SET creator_orca_session_id = ?, creator_turn_source = ? WHERE id = ?'
          )
          .run(session, [0, 1, 49].includes(index) ? 'connector' : null, id)
        return id
      })
      createWorkerChain(1)
      if (mode === 'file') {
        watchReader()
      }
      const runtime = createRuntime()
      const workers = await readSessionWorkers(runtime, session)
      expect(workers.map((worker) => worker.dispatchId)).toEqual(ids.toReversed().slice(0, 50))
      const connectors = await readSessionWorkers(runtime, session, { connectorOnly: true })
      expect(connectors.map((worker) => worker.dispatchId)).toEqual([ids[49], ids[1]])
      expect(await readSessionWorkers(runtime, 'missing')).toEqual([])
    }
  )

  it('keeps an old open worker after 900 finished workers, newest first, excluding other chats and using the creator indexes', async () => {
    const sessionA = testOrcaSessionId('01950000-0000-7000-8000-0000000000a1')
    const sessionB = testOrcaSessionId('01950000-0000-7000-8000-0000000000b2')
    const oldOpenId = createSessionWorker(sessionA, 'old open', { open: true })
    const otherOpenId = createSessionWorker(sessionB, 'other open', { open: true })
    const otherFinishedId = createSessionWorker(sessionB, 'other finished')
    const finishedIds: string[] = []
    for (let i = 0; i < 900; i += 1) {
      finishedIds.push(createSessionWorker(sessionA, `finished ${i}`))
    }

    watchThreads()
    const workers = await readSessionWorkers(createRuntime(), sessionA)

    const expectedIds = [
      ...finishedIds.slice(-ORCHESTRATION_SESSION_WORKERS_LIMIT).toReversed(),
      oldOpenId
    ]
    expect(workers).toHaveLength(51)
    expect(workers.map((worker) => worker.dispatchId)).toEqual(expectedIds)
    expect(sessionWorkerIsRunning(workers.at(-1)!)).toBe(true)
    expect(
      workers.some(
        (worker) => worker.dispatchId === otherOpenId || worker.dispatchId === otherFinishedId
      )
    ).toBe(false)
    expect(readerReads).toEqual(['dispatchWorkerListing', 'dispatchWorkerRows'])
    expect(mainWorkerRecordSql).toEqual([])

    const plan = db.db
      .prepare(`EXPLAIN QUERY PLAN ${DISPATCHES_CREATED_BY_ANY_SQL}`)
      .all(JSON.stringify([sessionA]), JSON.stringify([]), ORCHESTRATION_SESSION_WORKERS_LIMIT)
      .map((row) =>
        typeof row === 'object' && row !== null && 'detail' in row ? String(row.detail) : ''
      )
    expect(plan.some((line) => line.includes('idx_dispatch_creator_orca_session_id'))).toBe(true)
    expect(plan.some((line) => line.includes('idx_dispatch_active_creator_orca_session'))).toBe(
      true
    )
    expect(plan.some((line) => /SCAN dispatch_contexts\b/.test(line))).toBe(false)
  })

  it('returns an old open connector worker in a connector-only read after 900 finished workers', async () => {
    const sessionA = testOrcaSessionId('01950000-0000-7000-8000-0000000000a1')
    const oldOpenConnectorId = createSessionWorker(sessionA, 'old open connector', {
      open: true,
      connector: true
    })
    createSessionWorker(sessionA, 'old open non-connector', { open: true })
    for (let i = 0; i < 900; i += 1) {
      createSessionWorker(sessionA, `finished ${i}`)
    }
    const recentConnectorId = createSessionWorker(sessionA, 'recent finished connector', {
      connector: true
    })

    watchThreads()
    const workers = await readSessionWorkers(createRuntime(), sessionA, { connectorOnly: true })

    expect(workers.map((worker) => worker.dispatchId)).toEqual([
      recentConnectorId,
      oldOpenConnectorId
    ])
    expect(sessionWorkerIsRunning(workers[1]!)).toBe(true)
    expect(readerReads).toEqual(['dispatchWorkerListing', 'dispatchWorkerRows'])
    expect(mainWorkerRecordSql).toEqual([])
  })

  // #78607: selecting session dispatches on main blocked input during a slow SQLite read.
  it.each([
    { mode: 'all', rpc: 2 },
    { mode: 'connector', rpc: 2 },
    { mode: 'empty', rpc: 1 }
  ])('keeps $mode session selection in the listing request at scale', async ({ mode, rpc }) => {
    watchReader()
    const runtime = createRuntime()
    await readSessionWorkers(runtime, 'warmup')
    const io = countIo()
    try {
      io.spy('sql', db.db, 'prepare')
      await expectIoAtScale(
        (size) => {
          const session = `chat-${size}`
          const assign = db.db.prepare(
            "UPDATE dispatch_contexts SET creator_orca_session_id = ?, creator_turn_source = 'connector' WHERE id = ?"
          )
          for (let i = 0; i < size; i++) {
            assign.run(session, createWorkerChain(1)[0])
          }
          return session
        },
        async (session, size) => {
          const workers = await readSessionWorkers(
            runtime,
            mode === 'empty' ? 'missing' : session,
            {
              connectorOnly: mode === 'connector'
            }
          )
          expect(workers).toHaveLength(mode === 'empty' ? 0 : size)
        },
        { io, n: 5, ceiling: { fs: 0, rpc, sql: 0 } }
      )
    } finally {
      io.restore()
    }
  })

  it('reads session workers in two reader reads and no worker-record SQL on the runtime connection', async () => {
    const ids = [createWorkerChain(1)[0], createWorkerChain(1)[0], createWorkerChain(1)[0]]
    watchThreads()

    const workers = await readDispatchWorkers(createRuntime(), ids)

    expect(workers.map((worker) => worker.dispatchId).sort()).toEqual([...ids].sort())
    expect(workers.map((worker) => [worker.state, worker.title])).toEqual([
      ['failed', 'T0'],
      ['failed', 'T0'],
      ['failed', 'T0']
    ])
    expect(readerReads).toEqual(['dispatchWorkerListing', 'dispatchWorkerRows'])
    expect(mainWorkerRecordSql).toEqual([])
  })

  it('reads bot linked workers across follow-up chains in two reader reads', async () => {
    const chains = [createWorkerChain(3), createWorkerChain(2)]
    watchThreads()

    const workers = await readWorkers(createRuntime(), [chains[0][0], chains[1][0]])

    expect(workers.get(chains[0][0])).toMatchObject({
      dispatchId: chains[0][2],
      state: 'failed',
      title: 'T2'
    })
    expect(workers.get(chains[1][0])).toMatchObject({
      dispatchId: chains[1][1],
      state: 'failed',
      title: 'T1'
    })
    expect(readerReads).toEqual(['workerLineageRows', 'dispatchWorkerListing'])
    expect(mainWorkerRecordSql).toEqual([])
  })

  // #79303: this join ran on main, which stopped for hours when the read never returned.
  it('reads server-owned workers on the reader and leaves them out when that read fails', async () => {
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'Remote', taskTitle: 'Remote' })
    db.db
      .prepare(
        `INSERT INTO remote_run_links (conversation_id, run_id, environment_id, peer_fingerprint, home_fingerprint, server_name, state)
         VALUES ('conv_1', 'run_legacy_local', 'env_srv', 'fp_peer', 'fp_home', 'Build Box', 'open')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status, worker_state, agent)
         VALUES ('ctx_remote', 'conv_1', 'run_legacy_local', 'env_srv', ?, 'dispatched', 'ready', 'codex')`
      )
      .run(task.id)
    watchThreads()

    const workers = await readWorkers(createRuntime(), ['ctx_remote', 'ctx_gone'])

    expect(workers.get('ctx_remote')).toMatchObject({
      state: 'working',
      title: 'Remote',
      host: 'env_srv',
      hostName: 'Build Box'
    })
    expect(workers.get('ctx_gone')).toBeNull()
    expect(readerReads.at(-1)).toBe('serverOwnedWorkerRows')
    expect(mainWorkerRecordSql).toEqual([])

    db.db.exec('DROP TABLE remote_run_links')
    const unread = await readWorkers(createRuntime(), ['ctx_remote', 'ctx_gone'])
    expect(unread.size).toBe(0)
    expect(mainWorkerRecordSql).toEqual([])
  })

  it('compacts large Task spec and result payloads on the reader thread while preserving title and summary', async () => {
    const hugeSpec = `Fix orchestration stalls\n${'x'.repeat(20_000)}`
    const hugeBody = `Concise worker report summary. ${'y'.repeat(20_000)}`
    const task = db.createTask({ runId: 'run_legacy_local', spec: hugeSpec })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 50,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    db.db
      .prepare('UPDATE tasks SET result = ? WHERE id = ?')
      .run(JSON.stringify({ subject: 'Done', body: hugeBody }), task.id)
    db.failDispatch(dispatch.id, 'exit 0', { workerProcessExited: true })
    watchThreads()

    const [worker] = await readDispatchWorkers(createRuntime(), [dispatch.id])

    expect(worker?.title).toBe('Fix orchestration stalls')
    expect(worker?.summary?.startsWith('Concise worker report summary.')).toBe(true)
    expect(worker?.summary?.length).toBe(280)
    expect(readerReads).toEqual(['dispatchWorkerListing', 'dispatchWorkerRows'])
    expect(Math.max(...readerResponseSizes)).toBeLessThan(8_000)
    expect(mainWorkerRecordSql).toEqual([])
  })

  it('runs bot activity recordedWorkers creator lookup on the orchestration reader thread', async () => {
    const creatorSessionId = testOrcaSessionId('01950000-0000-7000-8000-000000000001')
    const task = db.createTask({
      runId: 'run_legacy_local',
      spec: 'Bot task',
      taskTitle: 'Bot task'
    })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: creatorSessionId },
      maxDepth: 50,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    db.failDispatch(dispatch.id, 'exit 0', { workerProcessExited: true })
    watchThreads()
    const prepareSpy = vi.spyOn(db.db, 'prepare')

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recordedWorkers reads only getOrchestrationDb and getOrchestrationFleetAgentStatusSnapshot.
    const host = runtimeBotActivityHost(createRuntime() as unknown as OrcaRuntimeService)
    const recorded = await host.recordedWorkers({
      orcaSessionIds: [creatorSessionId],
      paneKeys: []
    })

    expect(recorded.map((entry) => entry.worker.dispatchId)).toEqual([dispatch.id])
    expect(readerReads).toEqual([
      'dispatchesCreatedByAny',
      'dispatchWorkerListing',
      'dispatchWorkerRows'
    ])
    const mainCreatorSql = prepareSpy.mock.calls
      .map(([sql]) => String(sql))
      .filter((sql) => sql.includes('WITH created AS'))
    expect(mainCreatorSql).toEqual([])
    expect(mainWorkerRecordSql).toEqual([])
  })

  it('keeps non-structured, structured-worker, and /clear-successor chat status rows while dropping unrelated chats', () => {
    const structuredSession = testOrcaSessionId('01950000-0000-7000-8000-000000000010')
    const chatSession = testOrcaSessionId('01950000-0000-7000-8000-000000000011')
    const clearedSuccessor = testOrcaSessionId('01950000-0000-7000-8000-000000000012')
    const records = new Map<string, Record<string, unknown>>([
      [structuredSession, { sessionId: structuredSession, location: { executionHostId: 'local' } }],
      [
        chatSession,
        {
          sessionId: chatSession,
          location: { executionHostId: 'local' },
          conversationCommand: {
            command: 'clear',
            phase: 'committed',
            replacementSessionId: clearedSuccessor
          }
        }
      ],
      [clearedSuccessor, { sessionId: clearedSuccessor, location: { executionHostId: 'local' } }]
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readAgentSessionRecordStore reads only deps.store.getConversation/listConversations/getVisibleSessionTabIndex.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getConversation: (id: string) => records.get(id) ?? null,
          listConversations: () => [...records.values()],
          getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [...records.keys()] })
        }
      }
    } as unknown as StructuredAgentSessionHost)

    const structuredHandle = mintStructuredWorkerHandle()
    const structuredTask = db.createTask({ runId: 'run_legacy_local', spec: 'Structured worker' })
    const structuredDispatch = db.createDispatchContext({
      taskId: structuredTask.id,
      assigneeHandle: structuredHandle,
      processIncarnation: structuredWorkerProcessIncarnation(structuredSession),
      creator: { kind: 'system' },
      maxDepth: 50
    })
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources
           (id, origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids, terminal_handle,
            pane_key, process_incarnation, ownership_state, release_state)
         VALUES ('wtr_keep', ?, ?, '[]', ?, 'tab-s:leaf-s', ?, 'owned', 'not_requested')`
      )
      .run(
        structuredDispatch.id,
        structuredDispatch.id,
        structuredHandle,
        structuredWorkerProcessIncarnation(structuredSession)
      )
    const chatTask = db.createTask({ runId: 'run_legacy_local', spec: 'Chat worker' })
    const chatDispatch = db.createDispatchContext({
      taskId: chatTask.id,
      assigneeHandle: formatOrcaSessionAddress(chatSession),
      creator: { kind: 'system' },
      maxDepth: 50
    })
    const listed = db.listWorkerTerminalResources({
      dispatchIds: [structuredDispatch.id, chatDispatch.id]
    })

    const row = (paneKey: string, structuredHost?: 'owned' | 'held'): AgentStatusIpcPayload => ({
      paneKey,
      connectionId: null,
      state: 'working',
      agentType: 'claude',
      prompt: '',
      stateStartedAt: 1_000,
      receivedAt: 1_000,
      ...(structuredHost ? { structuredHost } : {})
    })
    const keptPanes = [
      'tab-1:leaf-1',
      chatPaneKey(structuredSession),
      chatPaneKey(chatSession),
      chatPaneKey(clearedSuccessor)
    ]
    const unrelatedChats = Array.from({ length: 200 }, (_, index) =>
      row(
        `structured-agent-session-01950000-0000-7000-8000-${String(index + 100).padStart(12, '0')}:leaf`,
        'held'
      )
    )
    let seenPaneKeys: string[] = []
    const runtime = {
      ...createRuntime(),
      getAgentStatusSnapshotFn: () => [
        row(keptPanes[0]),
        row(keptPanes[1], 'owned'),
        row(keptPanes[2], 'owned'),
        row(keptPanes[3], 'owned'),
        ...unrelatedChats
      ],
      getOrchestrationFleetAgentStatusSnapshot: (
        _context: unknown,
        rows?: AgentStatusIpcPayload[]
      ) => {
        seenPaneKeys = (rows ?? []).map((entry) => entry.paneKey)
        return []
      }
    }

    const evidence = readDispatchFleetEvidence(runtime, listed)

    expect(seenPaneKeys).toEqual(keptPanes)
    expect([...evidence.chatStatusRows.keys()]).toEqual(keptPanes)
  })

  it('memoizes resolveStructuredWorkerAuthority per StructuredWorkerReadContext without double resource lookups', () => {
    const handle = mintStructuredWorkerHandle()
    const sessionId = '01950000-0000-7000-8000-000000000099'
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'Structured worker' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 50,
      taskId: task.id,
      startOptions: { agent: 'claude' }
    })
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources
           (id, origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids, terminal_handle,
            pane_key, process_incarnation, ownership_state, release_state)
         VALUES ('wtr_memo', ?, ?, '[]', ?, 'tab-s:leaf-s', ?, 'owned', 'not_requested')`
      )
      .run(dispatch.id, dispatch.id, handle, structuredWorkerProcessIncarnation(sessionId))
    const byHandleSpy = vi.spyOn(db, 'getWorkerTerminalResourceByHandle')
    const context = createStructuredWorkerReadContext({
      records: null,
      visibility: { installed: false, isListed: () => false }
    })

    resolveStructuredWorkerAuthority(handle, db, context)
    resolveStructuredWorkerAuthority(handle, db, context)
    resolveStructuredWorkerAuthority(handle, db, context)

    expect(byHandleSpy).toHaveBeenCalledTimes(1)
  })
})
