import { afterEach, expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { createStructuredMailboxPointerHost } from '../../../../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import { setStructuredAgentSessionHost } from '../structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

// Codex's steer carries no settings: a message choosing another effort than its turn needs a new one.
let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
})

/** The card as clients see it: waiting, and never drawn as a steer into the running turn. */
async function expectWaitingCard(current: QueuedMessageTestRig, messageId: string) {
  expect(await current.journal().queuedMessages.get(messageId)).toMatchObject({
    state: 'waiting',
    deliveryMode: 'queue'
  })
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  const card = page.ok ? page.page.queuedMessages?.find((m) => m.messageId === messageId) : null
  expect(card).toMatchObject({ state: 'waiting' })
  expect(card).not.toHaveProperty('steers')
}

async function expectSentWithEffort(current: QueuedMessageTestRig, id: string, effort: string) {
  await eventually(async () =>
    expect(await current.handoff(id)).toMatchObject({
      options: { effort },
      handedOverAt: expect.any(Number)
    })
  )
}

/** Opens the running turn of a send the queue handed over while the agent was starting, as Codex
 *  does: the turn starts before its opener settles, so the chat never looks idle in between. */
async function openTurnFor(current: QueuedMessageTestRig, submissionId: string) {
  const id = { provider: 'codex' as const, threadId: THREAD, turnId: 'opened-turn', ordinal: 0 }
  const userItemId = agentJournalSubmissionKey(submissionId)
  const turn = { kind: 'turn' as const, turnId: 'opened-turn', userItemId, startedAt: NOW }
  const place = { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  await current.journal().appendItem(id, { ...turn, state: 'running' }, place)
  await current.settleAccepted(submissionId, 'opening')
  return () =>
    current
      .journal()
      .appendItem(
        id,
        { ...turn, state: 'completed', completedAt: NOW + 1, outcome: 'success' },
        place
      )
}

it('holds Send now while the queue opens a turn, then requeues a mismatched steer while a matching one joins', async () => {
  const current = await createQueuedMessageTestRig({ reportsEffort: 'xhigh', starting: true })
  rig = current
  await current.host.history({ sessionId: SESSION, direction: 'tail' })
  const insert = (messageId: string, effort: string) =>
    current.journal().queuedMessages.insert({
      messageId,
      body: hostTestMessage(messageId),
      unattended: false,
      deliveryMode: 'queue',
      options: { effort },
      optionsAgent: 'codex'
    })
  await insert('opener', 'xhigh')
  await eventually(async () =>
    expect(await current.journal().queuedMessages.get('opener')).toMatchObject({
      state: 'dispatched'
    })
  )
  await insert('mismatched', 'high')
  await insert('matching', 'xhigh')
  await insert('returned', 'xhigh')
  await current.journal().queuedMessages.returnStopped(['returned'])

  // The opener's turn has not started: other settings wait for it, the opener's own hand over.
  expect(await current.sendNow('mismatched')).toMatchObject({ ok: true })
  expect(await current.journal().queuedMessages.get('mismatched')).toMatchObject({
    state: 'waiting',
    deliveryMode: 'steer'
  })
  expect(await current.sendNow('matching')).toMatchObject({ ok: true })
  expect(await current.journal().queuedMessages.get('matching')).toMatchObject({
    state: 'dispatched'
  })
  // A returned card never waits as a steer, so its Retry still sends while the turn opens.
  expect(await current.sendNow('returned')).toMatchObject({ ok: true })
  expect(await current.journal().queuedMessages.get('returned')).not.toMatchObject({
    state: 'returned'
  })

  await current.proveStart()
  await expectSentWithEffort(current, 'opener', 'xhigh')
  const finish = await openTurnFor(current, await current.handoffId('opener'))
  await expectSentWithEffort(current, 'returned', 'xhigh')
  await current.settleAccepted(await current.handoffId('returned'), 'returned')
  await expectSentWithEffort(current, 'matching', 'xhigh')
  await current.settleAccepted(await current.handoffId('matching'), 'matching')
  await eventually(() => expectWaitingCard(current, 'mismatched'))

  await finish()
  await expectSentWithEffort(current, 'mismatched', 'high')
})

it('keeps a retried card of another effort for its own turn when the queue is opening one', async () => {
  const current = await createQueuedMessageTestRig({ reportsEffort: 'xhigh', starting: true })
  rig = current
  await current.host.history({ sessionId: SESSION, direction: 'tail' })
  for (const [messageId, effort] of [
    ['opener', 'xhigh'],
    ['retried', 'high']
  ]) {
    await current.journal().queuedMessages.insert({
      messageId,
      body: hostTestMessage(messageId),
      unattended: false,
      deliveryMode: 'queue',
      options: { effort },
      optionsAgent: 'codex'
    })
  }
  await eventually(async () =>
    expect(await current.journal().queuedMessages.get('opener')).toMatchObject({
      state: 'dispatched'
    })
  )
  await current.journal().queuedMessages.returnStopped(['retried'])
  expect(await current.sendNow('retried')).toMatchObject({ ok: true })

  await current.proveStart()
  await expectSentWithEffort(current, 'opener', 'xhigh')
  const finish = await openTurnFor(current, await current.handoffId('opener'))
  for (let look = 0; look < 5; look += 1) {
    await current.host.serialize(SESSION, async () => {})
  }
  expect((await current.handoff('retried'))?.handedOverAt).toBeFalsy()
  await finish()
  await expectSentWithEffort(current, 'retried', 'high')
})

/** A card queued with `carried` while a gpt-6.1-sol turn runs. */
async function queueDuringTurn(carried: Record<string, string>) {
  const running = { model: 'gpt-6.1-sol', effort: 'xhigh', interactionMode: 'default' } as const
  const current = await createQueuedMessageTestRig({
    reportsModel: running.model,
    reportsEffort: running.effort,
    reportsInteractionMode: running.interactionMode
  })
  rig = current
  const finish = await openTurnFor(current, await current.workingSend({ carried: running }))
  const queued = await current.send('queued', 'queue-if-active', {
    carried: { ...running, ...carried }
  }).result
  const messageId = queued.ok && 'queued' in queued.value ? queued.value.queued.messageId : ''
  await expectWaitingCard(current, messageId)
  return { current, finish, messageId, dispatched: current.dispatch.mock.calls.length }
}

it('steers a card with another model into the running turn, free to open its own if that ended', async () => {
  const { current, messageId, dispatched } = await queueDuringTurn({ model: 'gpt-6.3-astra' })

  expect(await current.sendNow(messageId)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(dispatched + 1))
  const [input] = current.dispatch.mock.calls[dispatched]!
  expect(input.executionOptions).toMatchObject({ model: 'gpt-6.3-astra' })
  expect(input).not.toHaveProperty('liveTurnId')
})

it('keeps a picked Codex card waiting when Stop overtakes its write to the running turn', async () => {
  const { current, messageId, dispatched } = await queueDuringTurn({})
  expect((await current.host.currentWork(SESSION))?.activeTurnId()).toBe('opened-turn')
  const reached = Promise.withResolvers<void>()
  const leave = Promise.withResolvers<void>()
  let wrote = false
  current.dispatch.mockImplementationOnce(async ({ signal }) => {
    reached.resolve()
    await leave.promise
    signal?.throwIfAborted()
    wrote = true
    return { state: 'admitted' }
  })
  const picked = current.sendNow(messageId)
  try {
    await reached.promise
    expect(await current.journal().queuedMessages.get(messageId)).toMatchObject({
      state: 'dispatched'
    })
    const send = await current.handoff(messageId)
    expect(send).toMatchObject({ dispatchState: 'pending', handoverRecorded: true })
    // The agent is preparing it; the claim comes only right before a write.
    expect(send?.handedOverAt).toBeUndefined()
    expect((await current.host.currentWork(SESSION))?.activeTurnId()).toBe('opened-turn')
    expect(await current.stop()).toMatchObject({ ok: true, value: { cancelled: true } })
  } finally {
    leave.resolve()
    await picked
  }
  await eventually(async () =>
    expect(await current.handoff(messageId)).toMatchObject({
      dispatchState: 'rejected',
      rejection: { kind: 'cancelled', neverReachedAgent: true }
    })
  )
  expect(wrote).toBe(false)
  expect(current.dispatch).toHaveBeenCalledTimes(dispatched + 1)
  await expectWaitingCard(current, messageId)
  expect(await current.queuePause()).toEqual({ reason: 'stopped' })
})

it('never steers a card into a turn running on another approval mode than the chat', async () => {
  const { current, messageId, dispatched } = await queueDuringTurn({ model: 'gpt-6.3-astra' })
  current.adapter.runningPermissionMode = () => 'full-access'

  expect(await current.sendNow(messageId)).toMatchObject({ ok: false })
  await expectWaitingCard(current, messageId)
  expect(current.dispatch.mock.calls).toHaveLength(dispatched)
})

it('never steers a Plan card into a turn that acts', async () => {
  const { current, finish, messageId, dispatched } = await queueDuringTurn({
    model: 'gpt-6.3-astra',
    interactionMode: 'plan'
  })

  expect(await current.sendNow(messageId)).toMatchObject({ ok: false })
  await expectWaitingCard(current, messageId)
  expect(current.dispatch.mock.calls).toHaveLength(dispatched)

  await finish()
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(dispatched + 1))
  expect(current.dispatch.mock.calls[dispatched]![0].executionOptions).toMatchObject({
    model: 'gpt-6.3-astra',
    interactionMode: 'plan'
  })
})

/** A worker's result mailed to a chat saved on `saved` while its turn runs at standard speed. */
async function mailDuringTurn(saved: Record<string, string>, approval?: 'full-access') {
  const running = { model: 'gpt-6.1-sol', effort: 'xhigh', serviceTier: 'default' }
  const current = await createQueuedMessageTestRig()
  rig = current
  setStructuredAgentSessionHost(current.host)
  current.adapter.captureMessageSteeringInputs = () => ({
    kind: 'codex',
    compiler: { active: running, activeInput: running, defaults: running }
  })
  const finish = await openTurnFor(current, await current.workingSend({ carried: running }))
  await current.store.replaceSessionOptions({
    sessionId: SESSION,
    fence: 1,
    options: { ...running, ...saved },
    now: NOW
  })
  if (approval) {
    current.adapter.runningPermissionMode = () => approval
  }
  const operationId = hostTestOperationId()
  await createStructuredMailboxPointerHost().send({
    sessionId: SESSION,
    dispatchId: null,
    operationId,
    expectedRuntimeFence: 1,
    body: {
      ...hostTestMessage('worker_done'),
      from: {
        kind: 'agent',
        senders: [],
        orchestration: {
          message: 'mail-notice',
          mailbox: `orca_session_id:${SESSION}`,
          dispatchId: null,
          messages: []
        }
      }
    },
    stillOwed: () => true
  })
  return { current, finish, operationId }
}

it('steers orchestration mail into a turn on another speed than the chat', async () => {
  const { current, operationId } = await mailDuringTurn({ serviceTier: 'priority' })

  await eventually(async () =>
    expect(await current.handoff(operationId)).toMatchObject({
      options: { model: 'gpt-6.1-sol', effort: 'xhigh', serviceTier: 'default' },
      handedOverAt: expect.any(Number)
    })
  )
})

it.each<{ differs: string; saved: Record<string, string>; approval?: 'full-access' }>([
  { differs: 'Plan mode', saved: { serviceTier: 'priority', interactionMode: 'plan' } },
  {
    differs: 'approval mode',
    saved: { serviceTier: 'default' },
    approval: 'full-access'
  }
])(
  'holds orchestration mail for its own turn on the chat settings when $differs differs',
  async ({ saved, approval }) => {
    const { current, finish, operationId } = await mailDuringTurn(saved, approval)
    await current.host.queued.refresh.andDeliver(SESSION)
    await expectWaitingCard(current, operationId)

    await finish()
    await eventually(async () =>
      expect(await current.handoff(operationId)).toMatchObject({
        options: saved,
        handedOverAt: expect.any(Number)
      })
    )
  }
)

it('publishes status after delayed options-reported commits an owed turn model', async () => {
  let ranObserved = false
  const current = await createQueuedMessageTestRig({
    hostDeps: {
      bindWorkerRuntime: () => () => {
        ranObserved = true
      }
    }
  })
  rig = current
  current.dispatch.mockResolvedValueOnce({ state: 'admitted', ranOptions: {} })
  const events: AgentSessionStatusSummary[] = []
  current.host.subscribeStatus({
    id: 'listener',
    emit: (event) => {
      if (event.type === 'status' && event.session.sessionId === SESSION) {
        events.push(event.session)
      }
    }
  })
  await current.workingSend()
  await eventually(() => expect(ranObserved).toBe(true))
  await current.host.serialize(SESSION, async () => {})

  await current.host.handleAdapterEvent({
    type: 'options-reported',
    sessionId: SESSION,
    fence: 1,
    acquisitionGeneration: 'generation-1',
    reportedOptions: { model: 'gpt-6.3-astra' }
  })
  await eventually(() => expect(events.at(-1)?.model).toBe('gpt-6.3-astra'))
  expect(current.host.readStatusSummary(SESSION)?.model).toBe('gpt-6.3-astra')
})
