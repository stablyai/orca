import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PeerMailAckParams } from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import type {
  OrchestrationEnvironmentCallOptions,
  OrchestrationWorkerServer
} from '../../federation/environment-transport'
import { PeerMailRelay } from '../../federation/peer-mail/peer-mail-relay'
import { remoteWorkerShow } from '../../federation/remote-owned/remote-owned-reads'
import { reconcileLifecycleMessage } from '../../workers/lifecycle/lifecycle-reconciliation'
import { importRemoteOwnedItem } from './remote-owned-import'
import { adoptRemoteAttempt, recordRemoteStart, reserveRemotePlacement } from './remote-placements'
import {
  getRemoteRunLink,
  noteRemoteRunLinkError,
  openRemoteRunLink,
  remoteServerPin,
  type RemoteRunLinkRow
} from './remote-run-links'
import { getRemoteDispatch } from './remote-dispatch-records'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'Server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}
const TASK = 'task_0123456789ab'
const KEY = 'start-key'

// A worker_done sent on the paired server, queued home by the server's own trigger, and reread by mail delivery here.
describe('worker_done from a worker on a paired server', () => {
  let home: OrchestrationDb
  let server: OrchestrationDb
  let link: RemoteRunLinkRow
  let peerRunId: string

  beforeEach(() => {
    home = new OrchestrationDb(':memory:')
    server = new OrchestrationDb(':memory:')
    const homeRunId = home.createRun({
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
      peerRun: { runId: homeRunId, conversationId: link.conversation_id, label: 'home' }
    }).run_id
  })
  afterEach(() => {
    vi.useRealTimers()
    home.close()
    server.close()
  })

  function startOnServer(taskId: string, terminal: string): string {
    if (!server.getTask(taskId)) {
      server.createTask({ id: taskId, spec: 'work', runId: peerRunId })
    }
    return createRootDispatch(server, taskId, terminal).id
  }

  function queueWorkerDone(dispatchId: string, payload: { taskId: string; dispatchId: string }) {
    return server.insertMessage({
      from: 'term_worker',
      to: `run:${peerRunId}`,
      subject: 'done',
      body: 'report',
      type: 'worker_done',
      payload: JSON.stringify({ ...payload, outcome: 'succeeded' }),
      runId: peerRunId,
      senderDispatchId: dispatchId
    })
  }

  /** Sends worker_done on the server, imports everything it queued home, and rereads it here. */
  function deliverWorkerDone(dispatchId: string, payload: { taskId: string; dispatchId: string }) {
    const sent = queueWorkerDone(dispatchId, payload)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these columns.
    const items = server.db
      .prepare(
        `SELECT sequence, message_id AS messageId, kind, payload FROM federation_relay_items
         WHERE dispatch_id = ? AND direction = 'to_home' ORDER BY sequence`
      )
      .all(link.conversation_id) as {
      sequence: number
      messageId: string
      kind: string
      payload: string
    }[]
    for (const item of items) {
      importRemoteOwnedItem(home, remoteServerPin(SERVER), {
        ...item,
        conversationId: link.conversation_id
      })
    }
    return {
      result: reconcileLifecycleMessage(home, home.getMessageById(sent.id)!),
      message: home.getMessageById(sent.id)!
    }
  }

  it('delivers the report of a worker started with --on unchanged', () => {
    const dispatchId = startOnServer(TASK, 'term_worker')
    recordRemoteStart(home, {
      conversationId: link.conversation_id,
      taskId: TASK,
      dispatchId,
      requestKey: KEY,
      peerRunId
    })
    const { result, message } = deliverWorkerDone(dispatchId, { taskId: TASK, dispatchId })
    expect(result).toEqual({ action: 'ignored' })
    expect(message).toMatchObject({ type: 'worker_done', subject: 'done', body: 'report' })
  })

  const queued = () => server.listPendingFederationRelay(link.conversation_id, 'to_home')
  const page = () => ({
    items: queued().map((item) => ({
      conversationId: item.dispatch_id,
      sequence: item.sequence,
      messageId: item.message_id,
      kind: item.kind,
      payload: item.payload
    }))
  })

  function startRelay(options: {
    pull: (signal: AbortSignal | undefined) => Promise<unknown>
    resolve?: () => Promise<OrchestrationWorkerServer>
    readDb?: () => OrchestrationDb
  }) {
    const respond = async (
      method: string,
      params: unknown,
      signal?: AbortSignal
    ): Promise<unknown> => {
      if (method === 'orchestration.peerMailAck') {
        for (const ack of PeerMailAckParams.parse(params).acknowledgments) {
          server.acknowledgeFederationRelay({
            dispatchId: ack.conversationId,
            direction: 'to_home',
            throughSequence: ack.throughSequence
          })
        }
      }
      return method === 'orchestration.peerMailPull' ? options.pull(signal) : {}
    }
    const runtime = {
      getOrchestrationDb: options.readDb ?? (() => home),
      getRuntimeId: () => 'home',
      resolveOrchestrationWorkerServer: options.resolve ?? (async () => SERVER),
      notifyMessageArrived: () => {},
      callOrchestrationWorkerServer: (
        _id: string,
        method: string,
        params: unknown,
        _timeout?: number,
        _envelope?: unknown,
        call?: OrchestrationEnvironmentCallOptions
      ) => respond(method, params, call?.signal)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The fixture supplies the runtime methods used by this paired Run.
    const relay = new PeerMailRelay(runtime as unknown as OrcaRuntimeService, () => ({
      resolve: () => SERVER,
      call: async (_id, method, params) => ({
        id: method,
        ok: true,
        result: await respond(method, params),
        _meta: { runtimeId: 'server' }
      })
    }))
    return {
      relay,
      show: (dispatchId: string) =>
        remoteWorkerShow(
          {
            ...runtime,
            getPeerServerAnswerStatus: (id) => relay.answerStatus(id)
          },
          getRemoteDispatch(home, dispatchId)!
        )
    }
  }

  it('marks an answering server unreachable at the deadline and recovers its queued report', async () => {
    vi.useFakeTimers()
    const dispatchId = startOnServer(TASK, 'term_worker')
    recordRemoteStart(home, {
      conversationId: link.conversation_id,
      taskId: TASK,
      dispatchId,
      requestKey: KEY,
      peerRunId
    })
    const report = queueWorkerDone(dispatchId, { taskId: TASK, dispatchId })
    const stalled = Promise.withResolvers<AbortSignal | undefined>()
    let pulls = 0
    const { relay, show } = startRelay({
      pull: async (signal) => {
        pulls += 1
        if (pulls === 1) {
          return { items: [] }
        }
        if (pulls === 2) {
          stalled.resolve(signal)
          return new Promise<never>(() => {})
        }
        return queued().length > 0 ? page() : new Promise<never>(() => {})
      }
    })
    try {
      relay.ensure()
      const signal = await stalled.promise
      expect((await show(dispatchId)).server.reachable).toBe(true)
      await vi.advanceTimersToNextTimerAsync()
      expect(signal?.reason).toMatchObject({ code: 'runtime_timeout' })
      expect((await show(dispatchId)).server.reachable).toBe(false)
      await vi.advanceTimersToNextTimerAsync()
      await vi.waitFor(() => expect(queued()).toEqual([]))
      expect(home.getMessageById(report.id)?.subject).toBe('done')
      expect((await show(dispatchId)).server.reachable).toBe(true)
    } finally {
      relay.stop()
    }
  })

  it('retries a pending pairing lookup and ignores its late answer', async () => {
    vi.useFakeTimers()
    const lookup = Promise.withResolvers<OrchestrationWorkerServer>()
    const dispatchId = startOnServer(TASK, 'term_worker')
    const report = queueWorkerDone(dispatchId, { taskId: TASK, dispatchId })
    let first = true
    const { relay } = startRelay({
      resolve: async () => {
        if (!first) {
          return SERVER
        }
        first = false
        return lookup.promise
      },
      pull: async () => (queued().length > 0 ? page() : new Promise<never>(() => {}))
    })
    try {
      relay.ensure()
      await vi.advanceTimersToNextTimerAsync()
      expect(relay.answerStatus(SERVER.environmentId)?.unreachableSince).toEqual(expect.any(Number))
      await vi.advanceTimersToNextTimerAsync()
      await vi.waitFor(() => expect(queued()).toEqual([]))
      lookup.resolve({ ...SERVER, pairingRevision: 2 })
      await vi.advanceTimersByTimeAsync(0)
      expect(getRemoteRunLink(home, link.conversation_id)?.state).toBe('open')
      expect(home.getMessageById(report.id)?.subject).toBe('done')
    } finally {
      relay.stop()
    }
  })

  it.each(['stop', 'replace the database'] as const)(
    'ignores a late pull after %s',
    async (action) => {
      const response = Promise.withResolvers<unknown>()
      const pulled = Promise.withResolvers<AbortSignal | undefined>()
      const replacement = new OrchestrationDb(':memory:')
      let active = home
      const dispatchId = startOnServer(TASK, 'term_worker')
      const report = queueWorkerDone(dispatchId, { taskId: TASK, dispatchId })
      const { relay } = startRelay({
        readDb: () => active,
        pull: async (signal) => {
          pulled.resolve(signal)
          return response.promise
        }
      })
      try {
        relay.ensure()
        const signal = await pulled.promise
        if (action === 'stop') {
          relay.stop()
        } else {
          active = replacement
          relay.ensure()
        }
        expect(signal?.aborted).toBe(true)
        response.resolve(page())
        await new Promise<void>((resolve) => setImmediate(resolve))
        expect(home.getMessageById(report.id)).toBeUndefined()
        expect(replacement.getMessageById(report.id)).toBeUndefined()
        expect(queued().some((item) => item.message_id === report.id)).toBe(true)
        expect(relay.answerStatus(SERVER.environmentId)).toBeUndefined()
      } finally {
        relay.stop()
        replacement.close()
      }
    }
  )

  it('keeps a held item warning through a page of earlier duplicate items', () => {
    const dispatchId = startOnServer(TASK, 'term_worker')
    queueWorkerDone(dispatchId, { taskId: TASK, dispatchId })
    const items = page().items
    const held = items.at(-1)!
    const importItem = (item: typeof held) =>
      importRemoteOwnedItem(home, remoteServerPin(SERVER), item)
    for (const item of items.slice(0, -1)) {
      importItem(item)
    }
    const unreadable = { ...held, payload: 'invalid JSON' }
    expect(() => importItem(unreadable)).toThrow('its payload is not JSON')
    noteRemoteRunLinkError(
      home,
      link.conversation_id,
      new Error('The next item could not be read.')
    )
    importItem(items[0]!)
    expect(getRemoteRunLink(home, link.conversation_id)?.last_error).toBe(
      'The next item could not be read.'
    )
    importItem(held)
    expect(getRemoteRunLink(home, link.conversation_id)?.last_error).toBeNull()
  })

  it("delivers a follow-up's report although its Task exists only on the server", () => {
    startOnServer(TASK, 'term_worker')
    // A send to the finished worker starts its follow-up there under a new Task; this Orca records its Dispatch.
    const followTask = 'task_serveronly01'
    const dispatchId = startOnServer(followTask, 'term_worker_2')
    adoptRemoteAttempt(home, link, { taskId: followTask, dispatchId })
    const { result, message } = deliverWorkerDone(dispatchId, { taskId: followTask, dispatchId })
    expect(home.getTask(followTask)).toBeUndefined()
    expect(result).toEqual({ action: 'ignored' })
    expect(message).toMatchObject({ type: 'worker_done', subject: 'done', body: 'report' })
  })

  it('still rejects a report naming a Dispatch or Task this Orca does not know', () => {
    const dispatchId = startOnServer(TASK, 'term_worker')
    recordRemoteStart(home, {
      conversationId: link.conversation_id,
      taskId: TASK,
      dispatchId,
      requestKey: KEY,
      peerRunId
    })
    expect(
      deliverWorkerDone(dispatchId, { taskId: TASK, dispatchId: 'ctx_nowhere' }).result
    ).toMatchObject({ action: 'rejected', code: 'unknown_dispatch' })
    expect(
      deliverWorkerDone(dispatchId, { taskId: 'task_nowhere', dispatchId }).result
    ).toMatchObject({ action: 'rejected', code: 'unknown_task' })
  })
})
