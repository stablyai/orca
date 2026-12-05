import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { createRootDispatch } from '../runtime/orchestration/db/root-dispatch-test-fixture'
import type { OrchestrationWorkerServer } from '../runtime/orchestration/federation/environment-transport'
import { importRemoteOwnedItem } from '../runtime/orchestration/db/remote-owned/remote-owned-import'
import { reserveRemotePlacement } from '../runtime/orchestration/db/remote-owned/remote-placements'
import {
  openRemoteRunLink,
  remoteServerPin,
  type RemoteRunLinkRow
} from '../runtime/orchestration/db/remote-owned/remote-run-links'
import { readServerOwnedWorkers } from './bot-work-server-owned-worker'
import { readWorkerOnOwningServer, type OwnerServerRuntime } from './bot-work-owner-server-read'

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
})
