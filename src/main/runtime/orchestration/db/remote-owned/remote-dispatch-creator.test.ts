import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../orchestration-db'
import { readMessageSenderDispatch } from '../messages/message-sender-dispatch'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import type { OrchestrationWorkerServer } from '../../federation/environment-transport'
import { importRemoteOwnedItem } from './remote-owned-import'
import { adoptRemoteAttempt, reserveRemotePlacement } from './remote-placements'
import { getRemoteDispatch } from './remote-dispatch-records'
import {
  closeRemoteRunLink,
  openRemoteRunLink,
  remoteServerPin,
  type RemoteRunLinkRow
} from './remote-run-links'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'Server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}
const CHAT = testOrcaSessionId('starting-chat')
const TASK = 'task_0123456789ab'

// Every way a server's Dispatch becomes known here stamps the chat that started its work.
describe('the creator of a worker a paired server runs', () => {
  let home: OrchestrationDb
  let server: OrchestrationDb
  let link: RemoteRunLinkRow
  let peerRunId: string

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
      create: { spec: 'work' },
      creator: { kind: 'session', orcaSessionId: CHAT }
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

  /** A worker the server starts and readies in `worktree`, as its ordinary start records it. */
  function startOnServer(
    taskId: string,
    worktree: string,
    options: {
      followUpOf?: string
      creatorDispatchId?: string
      taskTitle?: string
      startOptions?: Record<string, unknown>
    } = {}
  ): string {
    server.createTask({ id: taskId, spec: 'work', runId: peerRunId, taskTitle: options.taskTitle })
    const id = createRootDispatch(server, taskId, `term_${taskId}`).id
    server.db
      .prepare(
        'UPDATE dispatch_contexts SET follow_up_of_dispatch_id = ?, creator_dispatch_id = ? WHERE id = ?'
      )
      .run(options.followUpOf ?? null, options.creatorDispatchId ?? null, id)
    server.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, start_options)
         VALUES (?, 'starting', ?, ?)`
      )
      .run(id, worktree, JSON.stringify(options.startOptions ?? {}))
    server.db.prepare("UPDATE worker_dispatches SET state = 'ready' WHERE dispatch_id = ?").run(id)
    return id
  }

  let imported = 0
  /** Imports everything the server queued home since the last import, as the relay does. */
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

  const stamp = (dispatchId: string) => {
    const row = getRemoteDispatch(home, dispatchId)
    return { creator: row?.creator_orca_session_id, worktree: row?.worktree_id }
  }

  it('a start this Orca never heard answered (restart) keeps its workspace from the queue', () => {
    const first = startOnServer(TASK, 'repo::/first')
    importQueue()
    expect(stamp(first)).toEqual({ creator: CHAT, worktree: 'repo::/first' })
  })

  it("snapshots a retained chat's effective agent and server-only follow-up title on its mail", () => {
    const first = startOnServer(TASK, 'repo::/first')
    const followUp = startOnServer('task_followup0001', 'repo::/first', {
      followUpOf: first,
      taskTitle: 'Review follow-up',
      startOptions: {
        agent: null,
        launch: { requested: { agent: null }, effective: { agent: 'codex' } }
      }
    })
    const sent = server.insertMessage({
      from: 'term_task_followup0001',
      to: `run:${peerRunId}`,
      runId: peerRunId,
      type: 'status',
      subject: 'Review',
      body: 'Ready',
      senderDispatchId: followUp
    })
    importQueue()
    expect(getRemoteDispatch(home, followUp)).toMatchObject({
      agent: 'codex',
      task_title: 'Review follow-up'
    })
    expect(readMessageSenderDispatch(home, sent.id)).toEqual({
      dispatchId: followUp,
      taskId: 'task_followup0001',
      title: 'Review follow-up',
      agent: 'codex',
      hostLabel: 'Server'
    })
  })

  it("inherits only a follow-up's agent when the older server omits its title", () => {
    const first = startOnServer(TASK, 'repo::/first', { startOptions: { agent: ' codex ' } })
    importQueue()
    const followUp = startOnServer('task_followup0001', 'repo::/first', { followUpOf: first })
    const helper = startOnServer('task_helper000001', 'repo::/helper', { creatorDispatchId: first })
    server.db
      .prepare(
        `UPDATE federation_relay_items SET payload = json_remove(payload, '$.task.title')
         WHERE dispatch_id = ? AND sequence > ? AND kind = 'worker_state'`
      )
      .run(link.conversation_id, imported)
    importQueue()
    expect(getRemoteDispatch(home, followUp)).toMatchObject({ agent: 'codex', task_title: null })
    expect(getRemoteDispatch(home, helper)).toMatchObject({
      agent: null,
      creator_orca_session_id: CHAT
    })
  })

  it("a follow-up and a worker's helper take the chat of the Dispatch before them, in any order", () => {
    const first = startOnServer(TASK, 'repo::/first')
    importQueue()
    const followUp = startOnServer('task_followup0001', 'repo::/first', { followUpOf: first })
    // The send's answer names it first, with nothing about who started it.
    adoptRemoteAttempt(home, link, { taskId: 'task_followup0001', dispatchId: followUp })
    const helper = startOnServer('task_helper000001', 'repo::/helper', {
      creatorDispatchId: followUp
    })
    importQueue()
    expect(stamp(followUp)).toEqual({ creator: CHAT, worktree: 'repo::/first' })
    expect(stamp(helper)).toEqual({ creator: CHAT, worktree: 'repo::/helper' })
  })

  it('an open worker stops running here once its server can no longer report it', () => {
    const first = startOnServer(TASK, 'repo::/first')
    importQueue()
    expect(home.listDispatchLinksByIds([first])[0]).toMatchObject({ status: 'dispatched' })
    closeRemoteRunLink(home, link.conversation_id, 'Pairing re-made.')
    expect(home.listDispatchLinksByIds([first])[0]).toMatchObject({
      status: 'failed',
      lastFailure: 'server_unlinked',
      completedAtKnown: true
    })
  })

  it("never takes another link's Dispatch as the earlier one, though its id matches", () => {
    const first = startOnServer(TASK, 'repo::/first', { startOptions: { agent: 'codex' } })
    importQueue()
    const otherRun = home.createRun({
      objective: 'o2',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const other = openRemoteRunLink(home, otherRun.id, { ...SERVER, environmentId: 'env_other' })
    adoptRemoteAttempt(home, other, {
      taskId: 'task_elsewhere001',
      dispatchId: 'ctx_elsewhere0001',
      followUpOf: first
    })
    expect(getRemoteDispatch(home, 'ctx_elsewhere0001')).toMatchObject({
      creator_orca_session_id: null,
      agent: null
    })
  })
})
