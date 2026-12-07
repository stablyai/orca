import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import type { OrchestrationWorkerServer } from '../../federation/environment-transport'
import { replayPeerRunQueue } from '../peer-runs/peer-run-queue-replay'
import { importRemoteOwnedItem, type PulledRemoteOwnedItem } from './remote-owned-import'
import { getRemoteDispatch, recordRemoteDispatchState } from './remote-dispatch-records'
import { recordRemoteStart, reserveRemotePlacement } from './remote-placements'
import {
  getRemoteRunLink,
  noteRemoteRunLinkError,
  openRemoteRunLink,
  remoteServerPin,
  type RemoteRunLinkRow
} from './remote-run-links'
import {
  restoreRemoteRunLinkPosition,
  rewindRemoteRunLink,
  skipRemoteRunLinkItem
} from './remote-run-link-reimport'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'Server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}
const TASK = 'task_0123456789ab'
const KEY = 'start-key'

describe('moving a remote Run queue on by hand', () => {
  let home: OrchestrationDb
  let server: OrchestrationDb
  let link: RemoteRunLinkRow
  let homeRunId: string
  let peerRunId: string
  let dispatchId: string

  beforeEach(() => {
    home = new OrchestrationDb(':memory:')
    server = new OrchestrationDb(':memory:')
    homeRunId = home.createRun({
      objective: 'o',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    }).id
    link = openRemoteRunLink(home, homeRunId, SERVER)
    reserveRemotePlacement(home, {
      link,
      taskId: TASK,
      requestKey: KEY,
      create: { spec: 'work' },
      creator: { kind: 'system' }
    })
    peerRunId = server.admitPeerRun({
      peerFingerprint: 'fp_home',
      peerRun: {
        runId: homeRunId,
        conversationId: link.conversation_id,
        label: 'home'
      }
    }).run_id
    server.createTask({ id: TASK, spec: 'work', runId: peerRunId })
    dispatchId = createRootDispatch(server, TASK, 'term_worker').id
    recordRemoteStart(home, {
      conversationId: link.conversation_id,
      taskId: TASK,
      dispatchId,
      requestKey: KEY,
      peerRunId
    })
  })
  afterEach(() => {
    home.close()
    server.close()
  })

  function pending(): PulledRemoteOwnedItem[] {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these columns.
    const rows = server.db
      .prepare(
        `SELECT sequence, message_id AS messageId, kind, payload FROM federation_relay_items
         WHERE dispatch_id = ? AND direction = 'to_home' AND acked_at IS NULL ORDER BY sequence`
      )
      .all(link.conversation_id) as Omit<PulledRemoteOwnedItem, 'conversationId'>[]
    return rows.map((row) => ({
      ...row,
      conversationId: link.conversation_id
    }))
  }

  function importAndAck(items: PulledRemoteOwnedItem[]): void {
    for (const item of items) {
      importRemoteOwnedItem(home, remoteServerPin(SERVER), item)
    }
    ackThrough(Math.max(...items.map((item) => item.sequence)))
  }

  function ackThrough(sequence: number): void {
    server.acknowledgeFederationRelay({
      dispatchId: link.conversation_id,
      direction: 'to_home',
      throughSequence: sequence
    })
  }

  function sendWorkerDone(): string {
    return server.insertMessage({
      from: 'term_worker',
      to: `run:${peerRunId}`,
      subject: 'done',
      body: 'report',
      type: 'worker_done',
      payload: JSON.stringify({
        taskId: TASK,
        dispatchId,
        outcome: 'succeeded'
      }),
      runId: peerRunId,
      senderDispatchId: dispatchId
    }).id
  }

  function runMail(): { subject: string; body: string }[] {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these columns.
    return home.db
      .prepare(`SELECT subject, body FROM messages WHERE to_handle = ? AND type = 'status'`)
      .all(`run:${homeRunId}`) as { subject: string; body: string }[]
  }

  it('gets back a worker_done the server counts as delivered that never landed here', () => {
    importAndAck(pending())
    const before = getRemoteRunLink(home, link.conversation_id)!.last_imported_sequence
    const doneId = sendWorkerDone()
    // Acknowledged on the server without being imported here: nothing would ever bring it back.
    ackThrough(Math.max(...pending().map((item) => item.sequence)))
    expect(pending()).toEqual([])
    expect(home.getMessageById(doneId)).toBeUndefined()

    expect(
      replayPeerRunQueue(server, 'fp_other', {
        conversationId: link.conversation_id,
        afterSequence: before
      })
    ).toBeUndefined()
    const move = rewindRemoteRunLink(home, link.conversation_id, undefined)
    expect(move.sequence).toBe(before)
    expect(
      replayPeerRunQueue(server, 'fp_home', {
        conversationId: link.conversation_id,
        afterSequence: move.sequence
      })
    ).toBeGreaterThan(0)
    const replayed = pending()
    expect(replayed[0]!.sequence).toBe(before + 1)
    importAndAck(replayed)
    expect(home.getMessageById(doneId)).toMatchObject({
      type: 'worker_done',
      body: 'report'
    })
    expect(getRemoteRunLink(home, link.conversation_id)!.last_imported_sequence).toBe(
      replayed.at(-1)!.sequence
    )
  })

  it('files nothing twice when a replay covers items already imported here', () => {
    const doneId = sendWorkerDone()
    importAndAck(pending())
    const move = rewindRemoteRunLink(home, link.conversation_id, 0)
    replayPeerRunQueue(server, 'fp_home', {
      conversationId: link.conversation_id,
      afterSequence: move.sequence
    })
    importAndAck(pending())
    expect(
      home.db.prepare('SELECT COUNT(*) AS count FROM messages WHERE id = ?').get(doneId)
    ).toEqual({ count: 1 })
    expect(home.getTask(TASK)?.status).toBe(server.getTask(TASK)?.status)
  })

  it('reads on from where it was when the server refuses the replay', () => {
    importAndAck(pending())
    const before = getRemoteRunLink(home, link.conversation_id)!.last_imported_sequence
    const move = rewindRemoteRunLink(home, link.conversation_id, 0)
    restoreRemoteRunLinkPosition(home, move)
    expect(getRemoteRunLink(home, link.conversation_id)!.last_imported_sequence).toBe(before)
  })

  it('skips an item that cannot be imported only by hand, and records it', () => {
    importAndAck(pending())
    sendWorkerDone()
    const [stuck, ...rest] = pending()
    const unreadable = { ...stuck!, payload: '{' }
    let failure: unknown
    try {
      importRemoteOwnedItem(home, remoteServerPin(SERVER), unreadable)
    } catch (error) {
      failure = error
    }
    noteRemoteRunLinkError(home, link.conversation_id, failure)
    expect(getRemoteRunLink(home, link.conversation_id)!.last_error).toContain('not JSON')

    const move = skipRemoteRunLinkItem(home, link.conversation_id, stuck!.sequence, 'Server')
    expect(move.clearedError).toContain('not JSON')
    expect(getRemoteRunLink(home, link.conversation_id)).toMatchObject({
      last_imported_sequence: stuck!.sequence,
      last_error: null
    })
    expect(runMail()).toEqual([
      expect.objectContaining({
        body: expect.stringContaining(`to ${stuck!.sequence}`)
      })
    ])
    // The next pull takes it as imported, so its ack moves the queue on.
    expect(importRemoteOwnedItem(home, remoteServerPin(SERVER), unreadable)).toBeUndefined()
    expect(() =>
      skipRemoteRunLinkItem(home, link.conversation_id, stuck!.sequence, 'Server')
    ).toThrow(/already imported/)
    for (const item of rest) {
      importRemoteOwnedItem(home, remoteServerPin(SERVER), item)
    }
    expect(getRemoteRunLink(home, link.conversation_id)!.last_imported_sequence).toBe(
      rest.at(-1)?.sequence ?? stuck!.sequence
    )
  })

  it('clears why the queue stopped once an item imports again', () => {
    sendWorkerDone()
    const [first, ...rest] = pending()
    noteRemoteRunLinkError(home, link.conversation_id, new Error('stuck'))
    importRemoteOwnedItem(home, remoteServerPin(SERVER), first!)
    expect(getRemoteRunLink(home, link.conversation_id)!.last_error).toBeNull()
    expect(rest.length).toBeGreaterThan(0)
  })

  it('re-imports only from at or before what was imported here; moving forward is --skip', () => {
    importAndAck(pending())
    const before = getRemoteRunLink(home, link.conversation_id)!.last_imported_sequence
    expect(() => rewindRemoteRunLink(home, link.conversation_id, before + 5)).toThrow(/--skip/)
    expect(getRemoteRunLink(home, link.conversation_id)!.last_imported_sequence).toBe(before)
    expect(rewindRemoteRunLink(home, link.conversation_id, before).sequence).toBe(before)
  })

  it('brings back why the queue stopped only while nothing imported since the rewind', () => {
    importAndAck(pending())
    noteRemoteRunLinkError(home, link.conversation_id, new Error('stuck'))
    const quiet = rewindRemoteRunLink(home, link.conversation_id, 0)
    restoreRemoteRunLinkPosition(home, quiet)
    expect(getRemoteRunLink(home, link.conversation_id)!.last_error).toBe('stuck')

    const move = rewindRemoteRunLink(home, link.conversation_id, 0)
    sendWorkerDone()
    // A live pull imports a newer item while the replay waits: the queue is moving again.
    const [newer] = pending()
    importRemoteOwnedItem(home, remoteServerPin(SERVER), newer!)
    restoreRemoteRunLinkPosition(home, move)
    expect(getRemoteRunLink(home, link.conversation_id)).toMatchObject({
      last_error: null,
      last_imported_sequence: newer!.sequence
    })
  })

  it('keeps a finished Dispatch finished when a replay reads an older state of it again', () => {
    const finished = recordRemoteDispatchState(home, dispatchId, {
      status: 'completed',
      worker_state: 'succeeded',
      last_failure: null,
      agent: null
    })
    const replayed = recordRemoteDispatchState(home, dispatchId, {
      status: 'dispatched',
      worker_state: 'ready',
      last_failure: null,
      agent: null
    })
    expect(replayed).toMatchObject({
      status: 'completed',
      worker_state: 'succeeded'
    })
    expect(getRemoteDispatch(home, dispatchId)).toEqual(finished)
  })
})
