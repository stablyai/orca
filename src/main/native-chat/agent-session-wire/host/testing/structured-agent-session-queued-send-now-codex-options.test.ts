import { afterEach, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { QUEUE_BATCH_BLOCK_COPY } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestMessage
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { openBatchTurn } from './structured-agent-session-queue-batch.test-fixture'

// Codex's steer carries no settings: a message choosing another effort than its turn needs a new one.
let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

async function runningXhighTurn() {
  const current = await createQueuedMessageTestRig({
    reportsEffort: 'xhigh',
    hostDeps: { isProviderSwitchReleased: () => true }
  })
  rig = current
  return { current, finish: await openBatchTurn(current) }
}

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

it('refuses Send now on a held card with other Codex settings, never marking it a steer, and sends it after the turn', async () => {
  const { current, finish } = await runningXhighTurn()
  const messageId = 'mismatched'
  await current.journal().queuedMessages.insert({
    messageId,
    body: hostTestMessage(messageId),
    unattended: false,
    deliveryMode: 'queue',
    options: { effort: 'high' },
    optionsAgent: 'codex',
    holdReason: 'provider_switch'
  })

  expect(await current.sendNow(messageId)).toMatchObject({
    ok: false,
    refusal: { code: 'agent_session_operation_invalid', message: QUEUE_BATCH_BLOCK_COPY.settings }
  })
  await expectWaitingCard(current, messageId)
  expect(await current.handoff(messageId)).toBeUndefined()

  await finish('success')
  await expectSentWithEffort(current, messageId, 'high')
})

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

it('hands off a queued speed change once, only after Codex confirms it for the running turn', async () => {
  let tier = 'priority'
  let allowChange = false
  const current = await createQueuedMessageTestRig({
    wrapAdapter: (adapter) => ({
      ...adapter,
      captureMessageSteeringInputs: () => ({
        kind: 'codex',
        compiler: {
          active: { serviceTier: tier },
          activeInput: { serviceTier: tier },
          defaults: { serviceTier: 'priority' }
        }
      }),
      updateTurnServiceTier: async ({ turnId, serviceTier }) => {
        if (!allowChange || turnId !== 'running-turn') {
          return false
        }
        tier = serviceTier
        return true
      }
    })
  })
  rig = current
  const finish = await openBatchTurn(current)
  const followUp = await current.send('follow-up', 'queue-if-active', {
    carried: { serviceTier: 'default' }
  }).result
  if (!followUp.ok || !('queued' in followUp.value)) {
    throw new Error('expected a queued follow-up')
  }
  const { messageId } = followUp.value.queued
  expect(await current.sendNow(messageId)).toMatchObject({ ok: false })
  await expectWaitingCard(current, messageId)
  expect(await current.handoff(messageId)).toBeUndefined()

  allowChange = true
  expect(await current.sendNow(messageId)).toMatchObject({ ok: true })
  await eventually(async () =>
    expect(await current.handoff(messageId)).toMatchObject({
      options: { serviceTier: 'default' },
      handedOverAt: expect.any(Number)
    })
  )
  await current.settleAccepted(await current.handoffId(messageId), 'follow-up')
  await finish('success')
  const linked = await current.journal().reads.input({ kind: 'linked-to', messageId })
  expect(linked.submissions).toHaveLength(1)
})
