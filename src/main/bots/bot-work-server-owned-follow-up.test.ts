import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { createRootDispatch } from '../runtime/orchestration/db/root-dispatch-test-fixture'
import type { OrchestrationWorkerServer } from '../runtime/orchestration/federation/environment-transport'
import { importRemoteOwnedItem } from '../runtime/orchestration/db/remote-owned/remote-owned-import'
import { reserveRemotePlacement } from '../runtime/orchestration/db/remote-owned/remote-placements'
import {
  closeRemoteRunLink,
  openRemoteRunLink,
  remoteServerPin,
  type RemoteRunLinkRow
} from '../runtime/orchestration/db/remote-owned/remote-run-links'
import { newestFollowUpOf } from '../runtime/rpc/methods/orchestration/worker/observation/worker-show-custody'
import { readServerOwnedWorkers } from './bot-work-server-owned-worker'
import { readWorkerOnOwningServer, type OwnerServerRuntime } from './bot-work-owner-server-read'
import { readRemoteWorkspace } from './bot-work-remote-workspace'
import {
  BOT_WORK_REMOTE_READ_BUDGET_MS,
  workspaceReader,
  type BotWorkRuntime
} from './bot-work-runtime'
import type { BotWorkWorker } from './bot-work-types'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'Server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}
const TASK = 'task_0123456789ab'

// bot work list reads a worker started with --on as its newest follow-up, as it reads a local one.
describe('a bot work row for a worker a paired server runs', () => {
  let home: OrchestrationDb
  let server: OrchestrationDb
  let link: RemoteRunLinkRow
  let peerRunId: string
  let imported = 0

  beforeEach(() => {
    imported = 0
    home = new OrchestrationDb(':memory:')
    server = new OrchestrationDb(':memory:')
    const homeRunId = home.createRun({
      objective: 'o',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    }).id
    link = openRemoteRunLink(home, homeRunId, SERVER)
    reserveRemotePlacement(home, {
      link,
      taskId: TASK,
      requestKey: 'key',
      create: { spec: 'Write the report' },
      creator: { kind: 'system' }
    })
    peerRunId = server.admitPeerRun({
      peerFingerprint: 'fp_home',
      peerRun: { runId: homeRunId, conversationId: link.conversation_id, label: 'home' }
    }).run_id
  })
  afterEach(() => {
    home.close()
    server.close()
  })

  function startOnServer(taskId: string, worktree: string, followUpOf?: string): string {
    server.createTask({ id: taskId, spec: 'work', runId: peerRunId })
    const id = createRootDispatch(server, taskId, `term_${taskId}`).id
    server.db
      .prepare('UPDATE dispatch_contexts SET follow_up_of_dispatch_id = ? WHERE id = ?')
      .run(followUpOf ?? null, id)
    server.db
      .prepare(
        "INSERT INTO worker_dispatches (dispatch_id, state, worktree_id) VALUES (?, 'starting', ?)"
      )
      .run(id, worktree)
    server.db.prepare("UPDATE worker_dispatches SET state = 'ready' WHERE dispatch_id = ?").run(id)
    return id
  }

  function settleOnServer(dispatchId: string): void {
    server.db
      .prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?")
      .run(dispatchId)
    server.db
      .prepare("UPDATE worker_dispatches SET state = 'succeeded' WHERE dispatch_id = ?")
      .run(dispatchId)
  }

  function importQueue(): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these columns.
    const items = server.db
      .prepare(
        `SELECT sequence, message_id AS messageId, kind, payload FROM federation_relay_items
         WHERE dispatch_id = ? AND direction = 'to_home' AND sequence > ? ORDER BY sequence`
      )
      .all(link.conversation_id, imported) as {
      sequence: number
      messageId: string
      kind: string
      payload: string
    }[]
    for (const item of items) {
      imported = item.sequence
      importRemoteOwnedItem(home, remoteServerPin(SERVER), {
        ...item,
        conversationId: link.conversation_id
      })
    }
  }

  const runtime = () => ({
    getOrchestrationDb: () => home,
    resolveOrchestrationWorkerServer: async () => SERVER
  })

  it('follows the follow-up the server started, with its workspace and finish time', async () => {
    const first = startOnServer(TASK, 'repo::/first')
    importQueue()
    settleOnServer(first)
    const followUp = startOnServer('task_followup0001', 'repo::/first', first)
    const second = startOnServer('task_followup0002', 'repo::/first', followUp)
    importQueue()

    const running = (await readServerOwnedWorkers(runtime(), [first])).get(first)
    expect(running).toMatchObject({
      dispatchId: second,
      state: 'working',
      worktreeId: 'repo::/first',
      title: 'Write the report',
      settledAt: null
    })

    settleOnServer(second)
    importQueue()
    const done = (await readServerOwnedWorkers(runtime(), [first])).get(first)
    expect(done).toMatchObject({ dispatchId: second, state: 'completed' })
    expect(done?.settledAt).toEqual(expect.any(Number))
  })

  it("takes the server's word when its record here never heard the worker finish", async () => {
    const first = startOnServer(TASK, 'repo::/first')
    importQueue()
    // The follow-up and both settlements never came home: the record still says ready.
    settleOnServer(first)
    const followUp = startOnServer('task_followup0001', 'repo::/first', first)
    settleOnServer(followUp)
    const record = (await readServerOwnedWorkers(runtime(), [first])).get(first)!
    expect(record).toMatchObject({ dispatchId: first, state: 'working' })

    const asked: string[] = []
    const owner: OwnerServerRuntime = {
      ...runtime(),
      readMachineName: () => 'home',
      getRuntimeId: () => 'runtime_home',
      notifyMessageArrived: () => undefined,
      // The server's own worker-show, read from its own records.
      callOrchestrationWorkerServer: async (_environment, method, params) => {
        expect(method).toBe('orchestration.workerShow')
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker-show's params are always { dispatch }.
        const dispatch = (params as { dispatch: string }).dispatch
        asked.push(dispatch)
        const worker = server.getWorkerDispatch(dispatch)!
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly this column.
        const next = server.db
          .prepare('SELECT id FROM dispatch_contexts WHERE follow_up_of_dispatch_id = ?')
          .get(dispatch) as { id: string } | undefined
        return {
          worker: {
            state: worker.state,
            updatedAt: '2026-12-02T23:00:41.000Z',
            worktreeId: worker.worktree_id
          },
          handedOnTo: next?.id ?? null
        }
      }
    }
    const read = await readWorkerOnOwningServer(owner, record)
    expect(asked).toEqual([first, followUp])
    expect(read).toMatchObject({
      dispatchId: followUp,
      state: 'completed',
      worktreeId: 'repo::/first',
      settledAt: Date.parse('2026-12-02T23:00:41.000Z')
    })
  })

  it('follows a follow-up the server reopened in a new process, which takes no terminal over', async () => {
    const first = startOnServer(TASK, 'repo::/first')
    importQueue()
    settleOnServer(first)
    const reopened = startOnServer('task_followup0001', 'repo::/first', first)
    settleOnServer(reopened)
    const newest = startOnServer('task_followup0002', 'repo::/first', reopened)
    const record = (await readServerOwnedWorkers(runtime(), [first])).get(first)!

    const asked: string[] = []
    const owner: OwnerServerRuntime = {
      ...runtime(),
      readMachineName: () => 'home',
      getRuntimeId: () => 'runtime_home',
      notifyMessageArrived: () => undefined,
      // Each follow-up ran in its own process, so the server hands no terminal on.
      callOrchestrationWorkerServer: async (_environment, _method, params) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker-show's params are always { dispatch }.
        const dispatch = (params as { dispatch: string }).dispatch
        asked.push(dispatch)
        const worker = server.getWorkerDispatch(dispatch)!
        return {
          worker: { state: worker.state, worktreeId: worker.worktree_id },
          handedOnTo: null,
          newestFollowUp: newestFollowUpOf(server, dispatch)
        }
      }
    }
    const note = { progressNote: 'reading the first spec', progressUpdatedAt: 1 }
    const read = await readWorkerOnOwningServer(owner, { ...record, ...note })
    expect(asked).toEqual([first, newest])
    expect(read).toMatchObject({ dispatchId: newest, state: 'working' })
    // The first Dispatch's note isn't the newest one's; a read that stays on its Dispatch keeps it.
    expect(read?.progressNote).toBeUndefined()
    expect(
      await readWorkerOnOwningServer(owner, { ...record, ...note, dispatchId: newest })
    ).toMatchObject({ dispatchId: newest, ...note })
  })

  it('reads the workspace and its PR without a peer Run, per Run link', async () => {
    const other = openRemoteRunLink(
      home,
      home.createRun({ objective: 'p', coordinatorHandle: null, coordinatorPaneKey: null }).id,
      SERVER
    )
    const insert = home.db.prepare(
      `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status)
       VALUES (?, ?, ?, 'env_server', ?, 'dispatched')`
    )
    insert.run('ctx_closedlink01', link.conversation_id, link.run_id, TASK)
    insert.run('ctx_openlink0001', other.conversation_id, other.run_id, 'task_otherlink001')
    closeRemoteRunLink(home, link.conversation_id, 'reset')

    const methods: string[] = []
    const reader = {
      ...runtime(),
      readMachineName: () => 'home',
      getRuntimeId: () => 'runtime_home',
      notifyMessageArrived: () => undefined,
      // As the server admits it: a peer Run only on an orchestration method.
      callOrchestrationWorkerServer: async (
        _environment: string,
        method: string,
        _params: unknown,
        _timeoutMs?: number,
        metadata?: { orchestrationPeerRun?: unknown }
      ) => {
        if (metadata?.orchestrationPeerRun !== undefined && !method.startsWith('orchestration.')) {
          throw new Error(`${method} is not an orchestration method, so it takes no peer Run.`)
        }
        methods.push(method)
        return method === 'worktree.show'
          ? { worktree: { displayName: 'report', branch: 'report', head: 'abc123' } }
          : null
      }
    }
    const worker = (dispatchId: string) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read uses only these fields.
      ({ dispatchId, host: 'env_server', worktreeId: 'repo::/shared' }) as BotWorkWorker
    const cache = new Map()

    expect(await readRemoteWorkspace(reader, worker('ctx_closedlink01'), cache)).toBeNull()
    expect(await readRemoteWorkspace(reader, worker('ctx_openlink0001'), cache)).toMatchObject({
      name: 'report',
      branch: 'report',
      head: 'abc123',
      pullRequest: null
    })
    expect(methods).toEqual(['worktree.show', 'hostedReview.forBranch'])

    // Its list stopped waiting while the workspace was read: no PR lookup starts after that.
    methods.length = 0
    expect(
      await readRemoteWorkspace(reader, worker('ctx_openlink0001'), new Map(), Date.now())
    ).toMatchObject({ name: 'report', pullRequest: null })
    expect(methods).toEqual(['worktree.show'])
  })

  it("holds a list no longer than its budget, and never asks about a finished worker's workspace", async () => {
    home.db
      .prepare(
        `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status)
         VALUES ('ctx_silentsrv001', ?, ?, 'env_server', ?, 'dispatched')`
      )
      .run(link.conversation_id, link.run_id, TASK)
    const methods: string[] = []
    const reader = () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a remote workspace read uses only these members.
      workspaceReader({
        ...runtime(),
        readMachineName: () => 'home',
        getRuntimeId: () => 'runtime_home',
        notifyMessageArrived: () => undefined,
        // A server that never answers.
        callOrchestrationWorkerServer: (_environment: string, method: string) => {
          methods.push(method)
          return new Promise<never>(() => {})
        }
      } as unknown as BotWorkRuntime)
    const read = reader()
    const worker = (state: BotWorkWorker['state']) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read uses only these fields.
      ({
        dispatchId: 'ctx_silentsrv001',
        host: 'env_server',
        worktreeId: 'repo::/w',
        state
      }) as BotWorkWorker

    expect(await read(worker('completed'))).toBeNull()
    expect(methods).toEqual([])

    vi.useFakeTimers()
    try {
      const working = read(worker('working'))
      await vi.advanceTimersByTimeAsync(BOT_WORK_REMOTE_READ_BUDGET_MS)
      expect(await working).toBeNull()
      expect(methods).toEqual(['worktree.show'])

      const late = reader()
      await vi.advanceTimersByTimeAsync(BOT_WORK_REMOTE_READ_BUDGET_MS)
      expect(await late(worker('working'))).toBeNull()
      expect(methods).toEqual(['worktree.show'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('follows a follow-up that starts while the lineage is read', async () => {
    const first = startOnServer(TASK, 'repo::/first')
    importQueue()
    settleOnServer(first)
    const followUp = startOnServer('task_followup0001', 'repo::/first', first)
    const record = (await readServerOwnedWorkers(runtime(), [first])).get(first)!

    let newer: string | undefined
    const asked: string[] = []
    const owner: OwnerServerRuntime = {
      ...runtime(),
      readMachineName: () => 'home',
      getRuntimeId: () => 'runtime_home',
      notifyMessageArrived: () => undefined,
      callOrchestrationWorkerServer: async (_environment, _method, params) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker-show's params are always { dispatch }.
        const dispatch = (params as { dispatch: string }).dispatch
        asked.push(dispatch)
        // A newer follow-up starts between the first and the second read.
        if (dispatch === followUp && !newer) {
          settleOnServer(followUp)
          newer = startOnServer('task_followup0002', 'repo::/first', followUp)
        }
        const worker = server.getWorkerDispatch(dispatch)!
        return {
          worker: { state: worker.state, worktreeId: worker.worktree_id },
          handedOnTo: null,
          newestFollowUp: newestFollowUpOf(server, dispatch)
        }
      }
    }
    const read = await readWorkerOnOwningServer(owner, record)
    expect(asked).toEqual([first, followUp, newer])
    expect(read).toMatchObject({ dispatchId: newer, state: 'working', settledAt: null })
  })

  it("reads a follow-up's workspace through the Run it was read through", async () => {
    const insert = home.db.prepare(
      `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status, worktree_id)
       VALUES (?, ?, ?, 'env_server', ?, 'dispatched', 'repo::/shared')`
    )
    insert.run('ctx_runa00000001', link.conversation_id, link.run_id, TASK)
    // Another Run's newer record of the same workspace, its link closed.
    const other = openRemoteRunLink(
      home,
      home.createRun({ objective: 'p', coordinatorHandle: null, coordinatorPaneKey: null }).id,
      SERVER
    )
    insert.run('ctx_runb00000001', other.conversation_id, other.run_id, 'task_otherlink001')
    closeRemoteRunLink(home, other.conversation_id, 'reset')

    const owner: OwnerServerRuntime = {
      ...runtime(),
      readMachineName: () => 'home',
      getRuntimeId: () => 'runtime_home',
      notifyMessageArrived: () => undefined,
      callOrchestrationWorkerServer: async (_environment, method) => {
        if (method === 'orchestration.workerShow') {
          return {
            worker: { state: 'ready', worktreeId: 'repo::/shared' },
            newestFollowUp: 'ctx_followup0001'
          }
        }
        return method === 'worktree.show'
          ? { worktree: { displayName: 'report', branch: 'report', head: 'abc123' } }
          : null
      }
    }
    const fields = {
      dispatchId: 'ctx_runa00000001',
      host: 'env_server',
      worktreeId: 'repo::/shared',
      state: 'working'
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reads use only these fields.
    const worker = fields as BotWorkWorker
    const read = await readWorkerOnOwningServer(owner, worker)
    expect(read).toMatchObject({ dispatchId: 'ctx_followup0001' })
    expect(await readRemoteWorkspace(owner, read!, new Map())).toMatchObject({
      name: 'report',
      head: 'abc123'
    })
  })
})
