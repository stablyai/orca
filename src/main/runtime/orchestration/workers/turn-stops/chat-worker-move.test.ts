import { join } from 'node:path'
import { reportChatWorkerStop } from './chat-worker-provider-death'
import { expect, it, vi } from 'vitest'
import { worker } from './chat-worker-move.test-fixture'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import {
  rig,
  busy
} from '../../../../native-chat/agent-session-wire/host/structured-agent-session-manual-account-move.test-fixture'
import {
  HOST_TEST_SESSION as id,
  HOST_TEST_NOW
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import { ChatWorkerMoves } from './chat-worker-move'
import { relayed } from '../../../../native-chat/agent-session-wire/host/testing/provider-relay-kept-run.test-fixture'
import * as liveness from '../../../../provider-relay/provider-relay-run-liveness'

for (const waiting of [false, true]) {
  it.each(['before admission', 'failed start'])(
    `reports an interrupted worker once after %s, queued=${waiting}`,
    async (fault) => {
      const w = await worker({ waiting })
      if (fault === 'failed start') {
        rig.failNextStart(new Error('could not start'))
      } else {
        vi.spyOn(rig.host, 'send').mockRejectedValueOnce(new Error('before admission'))
      }
      const result = await rig.host.moveAccount(w.input)
      expect(result).toMatchObject({ outcome: 'interrupted-without-resume', exitProven: true })
      await Promise.all(w.escalations)
      expect(w.mail()).toHaveLength(1)
      expect(w.mail()[0].body).toContain('could not resume after switching accounts')
      w.guard().finish(result, 'lost')
      expect(w.mail()).toHaveLength(1)
      expect(readWorkerPresence(w.db, w.dispatch.id)).toMatchObject({
        presence: 'gone',
        fence: `${id}:1`
      })
      expect(w.db.dispatches.getDispatchContextById(w.dispatch.id)?.status).toBe('dispatched')
      if (fault === 'failed start') {
        expect(w.bot).toHaveBeenCalledTimes(1)
        expect(w.bot.mock.calls[0][0]).not.toHaveProperty('clientMessageId')
      }
    }
  )

  it.each(['success', 'late acceptance', 'refusal'])(
    `keeps the dispatch through %s, queued=${waiting}`,
    async (outcome) => {
      const w = await worker({ waiting })
      const controller = new AbortController()
      const pending = rig.host.moveAccount({ ...w.input, signal: controller.signal })
      await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
      if (outcome === 'refusal') {
        await rig.settleRejected(w.input.operationId, 'rejected')
        await pending
        await Promise.all(w.escalations)
        expect(w.bot).toHaveBeenCalledTimes(1)
        expect(w.mail()).toHaveLength(1)
        expect(w.mail()[0].body).not.toContain('could not resume after switching accounts')
        return
      }
      if (outcome === 'late acceptance') {
        await eventually(async () =>
          expect((await rig.submission(w.input.operationId))?.handedOverAt).toBeDefined()
        )
        controller.abort()
        expect((await pending).outcome).toBe('interrupted-unconfirmed')
        expect(w.mail()).toEqual([])
      }
      await rig.settleAccepted(w.input.operationId, 'continued')
      if (outcome === 'success') {
        expect((await pending).outcome).toBe('continued')
      }
      expect(w.mail()).toEqual([])
      const child = rig.host.collaboratorsForTests().sessions.get(id)!.child!
      await rig.host.handleAdapterEvent({
        type: 'ended',
        sessionId: id,
        cause: 'unexpected-exit',
        reason: 'provider exited',
        fence: child.fence,
        acquisitionGeneration: child.generation!,
        observedAt: HOST_TEST_NOW
      })
      await Promise.all(w.escalations)
      expect(w.mail()).toHaveLength(1)
    }
  )
}
it.each(['Stop', 'Cancel', 'reassignment'])(
  'leaves work alone after %s while closing',
  async (change) => {
    const w = await worker({ prompt: change === 'Cancel' })
    const closing = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<boolean>()
    rig.closeSession.mockImplementationOnce(() => {
      closing.resolve()
      return finish.promise
    })
    const pending = rig.host.moveAccount(w.input)
    await closing.promise
    const stopped = change === 'reassignment' ? undefined : w.cancel()
    if (change === 'reassignment') {
      w.reassign()
    }
    finish.resolve(true)
    if (stopped) {
      expect((await stopped).ok).toBe(true)
    }
    if (change === 'Cancel') {
      expect((await rig.journal().stopMarks.latest())?.event.reason).toBe('host-stop')
    }
    expect((await pending).outcome).toBe('interrupted-without-resume')
    expect(rig.starts).toHaveBeenCalledTimes(1)
    expect(w.mail()).toEqual([])
  }
)

it('keeps a resting worker quiet', async () => {
  const w = await worker({ resting: true })
  expect((await rig.host.moveAccount(w.input)).outcome).toBe('assigned')
  expect(w.mail()).toEqual([])
})

it('does not continue a reassigned worker during launch', async () => {
  const w = await worker()
  const release = rig.holdNextStart()
  const pending = rig.host.moveAccount(w.input)
  await eventually(() => expect(rig.starts).toHaveBeenCalledTimes(2))
  w.reassign()
  release()
  expect((await pending).outcome).toBe('interrupted-without-resume')
  expect(rig.dispatch).toHaveBeenCalledTimes(1)
  expect(w.mail()).toEqual([])
})

it('keeps a worker running if its coordinator stops the dispatch before the lane opens', async () => {
  const w = await worker()
  const gate = Promise.withResolvers<void>()
  void rig.host.serialize(id, () => gate.promise)
  const pending = rig.host.moveAccount(w.input)
  w.db.workerStops.beginWorkerStop(w.dispatch.id, 'test-runtime')
  gate.resolve()
  expect((await pending).outcome).toBe('refused')
  expect(rig.host.reads.agentRunning(id)).toBe(true)
  expect(w.mail()).toEqual([])
})

it('reports the proven relay exit if the deadline expires during the proof', async () => {
  const w = await worker()
  const run = { ...relayed(1, 2), fence: 1, agent: w.input.record.lease.ownerProcess! }
  const place = (record: typeof w.input.record) => ({ ...record, lastRunPlacement: run })
  const { store } = rig
  const get = store.getRecord.bind(store)
  const requireRecord = store.requireWritableRecord.bind(store)
  vi.spyOn(store, 'getRecord').mockImplementation((key) => {
    const record = get(key)
    return record ? place(record) : record
  })
  vi.spyOn(store, 'requireWritableRecord').mockImplementation((key) => place(requireRecord(key)))
  w.input.record = place(w.input.record)
  vi.spyOn(liveness, 'unroutedProviderRelayRunLiveness').mockImplementationOnce(async () => {
    w.input.deadline = 0
    return 'gone'
  })
  expect(await rig.host.moveAccount(w.input)).toMatchObject({
    outcome: 'interrupted-without-resume',
    exitProven: true
  })
  expect(w.mail()).toHaveLength(1)
})

it('reports a stopped turn when the writer exit is unproven', async () => {
  const w = await worker()
  rig.closeSession.mockImplementationOnce(async (_, observe) => {
    observe?.({ outcomeLost: true })
    return true
  })
  expect(await rig.host.moveAccount(w.input)).toMatchObject({
    outcome: 'interrupted-without-resume',
    exitProven: false
  })
  expect(w.mail()[0]?.body).toContain('has not seen it continue')
})

it('relays a refused Continue once and keeps the paired assignment', async () => {
  const w = await worker({ paired: true })
  const pending = rig.host.moveAccount(w.input)
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
  await rig.settleRejected(w.input.operationId, 'rejected')
  await pending
  await Promise.all(w.escalations)
  const ordinary = await rig.workingSend({
    fence: rig.store.requireWritableRecord(id).lease.runtimeFence
  })
  await rig.settleRejected(ordinary, 'ordinary refusal')
  await Promise.all(w.escalations)
  expect(w.relay()).toMatchObject([{ kind: 'escalation' }])
  expect(w.db.remoteAttachments.getRemoteDispatchAttachment(w.dispatch.id)?.state).toBe('ready')
})

it.each([false, true])('relays the late refusal after a deadline, queued=%s', async (waiting) => {
  const w = await worker({ paired: true, waiting })
  const release = rig.holdNextStart()
  const pending = rig.host.moveAccount(w.input)
  await eventually(() => expect(rig.starts).toHaveBeenCalledTimes(2))
  try {
    expect((await pending).outcome).toBe('interrupted-without-resume')
    expect(w.relay()).toEqual([])
  } finally {
    release()
  }
  await eventually(() => expect(w.relay()).toMatchObject([{ kind: 'escalation' }]))
})

it('consumes only the cancelled Continue refusal during startup', async () => {
  const w = await worker()
  const release = rig.holdNextStart()
  const pending = rig.host.moveAccount(w.input)
  await eventually(() => expect(rig.starts).toHaveBeenCalledTimes(2))
  const stop = w.cancel()
  release()
  await Promise.all([pending, stop])
  await eventually(() => expect(w.bot).toHaveBeenCalledTimes(1))
  await Promise.all(w.escalations)
  expect(w.mail()).toEqual([])
  const ordinary = await rig.workingSend({
    fence: rig.store.requireWritableRecord(id).lease.runtimeFence
  })
  await rig.settleRejected(ordinary, 'ordinary refusal')
  await Promise.all(w.escalations)
  expect(w.mail()).toHaveLength(1)
})

it('continues a plain chat if orchestration opens during startup', async () => {
  const input = await (await busy(false))()
  let db: OrchestrationDb | null = null
  const moves = new ChatWorkerMoves()
  input.beginChatWorkerMove = (m) =>
    moves.begin(m, { getDb: () => db, notify: vi.fn(), isWaitingForMail: () => false })
  const release = rig.holdNextStart()
  const pending = rig.host.moveAccount(input)
  await eventually(() => expect(rig.starts).toHaveBeenCalledTimes(2))
  db = new OrchestrationDb(':memory:')
  try {
    release()
    await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
    await rig.settleAccepted(input.operationId, 'continued')
    expect((await pending).outcome).toBe('continued')
  } finally {
    db.close()
  }
})

it('does not mail a stored loss again after reopening the database', async () => {
  const w = await worker({ durable: true })
  vi.spyOn(rig.host, 'send').mockRejectedValueOnce(new Error('before admission'))
  await rig.host.moveAccount(w.input)
  const mail = w.mail()
  expect(mail).toHaveLength(1)
  w.db.close()
  const reopened = new OrchestrationDb(join(rig.root, 'worker.db'))
  try {
    const dispatch = reopened.dispatches.getDispatchContextById(w.dispatch.id)!
    reportChatWorkerStop(
      reopened,
      { kind: 'local', dispatch },
      w.handle,
      { sessionId: id, fence: 1, reason: 'interrupted' },
      { ...w.deps, getDb: () => reopened }
    )
    expect(reopened.runDeliveries.getUnreadRunMailbox(dispatch.run_id, 20, ['escalation'])).toEqual(
      mail
    )
  } finally {
    reopened.close()
  }
})
