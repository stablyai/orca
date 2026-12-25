import { afterEach, expect, it } from 'vitest'
import { bindOrcadStopTerminalAdmission } from '../../../../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import { TerminalUpdateAdmission } from '../../../../runtime/terminal/stop/terminal-update-admission'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  QUEUED_RIG_CALLER,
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
import { openBatchTurn } from './structured-agent-session-queue-batch.test-fixture'

// Codex's steer carries no settings: a message choosing another effort than its turn needs a new one.
let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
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

async function runningSpeedTurn(owed = false) {
  const turn: {
    tier: string
    unknown?: boolean
    recover?: () => void
    allowChange: boolean
    duringChange?: () => Promise<void>
  } = {
    tier: 'priority',
    allowChange: true
  }
  const current = await createQueuedMessageTestRig({
    wrapAdapter: (adapter) => ({
      ...adapter,
      captureMessageSteeringInputs: () =>
        turn.unknown
          ? { kind: 'codex-tier-unknown' }
          : {
              kind: 'codex',
              compiler: {
                active: { serviceTier: turn.tier },
                activeInput: { serviceTier: turn.tier },
                defaults: { serviceTier: 'priority' }
              }
            },
      updateTurnServiceTier: async ({ turnId, serviceTier, legacyFast, onTierRestored }) => {
        if (!turn.allowChange || turnId !== 'running-turn') {
          return false
        }
        const previous = turn.tier
        turn.tier = legacyFast ? 'priority' : serviceTier
        await turn.duringChange?.()
        if (turn.unknown) {
          turn.recover = () => {
            turn.tier = previous
            turn.unknown = false
            onTierRestored?.()
          }
          return false
        }
        return {
          rollback: async () => {
            turn.tier = previous
          }
        }
      }
    })
  })
  rig = current
  return { current, turn, finish: await openBatchTurn(current, 'running-turn', owed) }
}

it('does not switch the running speed for text that another window edited', async () => {
  const { current, turn } = await runningSpeedTurn()
  const { id, result } = current.send('old draft', 'queue-if-active', {
    carried: { serviceTier: 'default' }
  })
  expect(await result).toMatchObject({ ok: true })
  const cards = current.journal().queuedMessages
  const fields = { messageId: id, expectedBodyFingerprint: (await cards.get(id))!.fingerprint }
  const edit = { ...fields, text: 'updated draft' }
  expect(
    await current.host.queuedMessageUpdate(
      { callerKey: 'window-2' },
      {
        ...edit,
        envelope: current.envelope(edit, 'agentSession.queuedMessageUpdate', hostTestOperationId())
      }
    )
  ).toMatchObject({ ok: true, value: { status: 'updated' } })
  const stale = await current.host.queuedMessageSend(QUEUED_RIG_CALLER, {
    ...fields,
    envelope: current.envelope(fields, 'agentSession.queuedMessageSend', hostTestOperationId())
  })
  expect(stale).toMatchObject({ ok: false, refusal: { code: 'agent_session_operation_invalid' } })
  expect(turn.tier).toBe('priority')
  await expectWaitingCard(current, id)
  expect(await current.handoff(id)).toBeUndefined()
  expect(await current.sendNow(id)).toMatchObject({ ok: true })
  expect(turn.tier).toBe('default')
})

it('keeps the card retryable and restores speed when an update blocks Send now mid-change', async () => {
  const { current, turn } = await runningSpeedTurn()
  const { id, result } = current.send('correction', 'queue-if-active', {
    carried: { serviceTier: 'default' }
  })
  expect(await result).toMatchObject({ ok: true })
  const admission = new TerminalUpdateAdmission()
  bindOrcadStopTerminalAdmission(admission)
  const changes: string[] = []
  turn.duringChange = async () => {
    changes.push(turn.tier)
    admission.close(60_000, 'update')
  }
  try {
    const blocked = { ok: false, refusal: { code: 'execution_owner_reconciling' } }
    expect(await current.sendNow(id)).toMatchObject(blocked)
    expect(turn.tier).toBe('priority')
    expect(await current.sendNow(id)).toMatchObject(blocked)
    expect(changes).toEqual(['default'])
    await expectWaitingCard(current, id)
    expect(await current.handoff(id)).toBeUndefined()
  } finally {
    admission.close(0, 'update')
  }
  turn.duringChange = undefined
  expect(await current.sendNow(id)).toMatchObject({ ok: true })
  expect(turn.tier).toBe('default')
  expect(
    (await current.journal().reads.input({ kind: 'linked-to', messageId: id })).submissions
  ).toHaveLength(1)
})

it('restores the running speed when the card is withdrawn during Send now', async () => {
  const { current, turn } = await runningSpeedTurn()
  const messageId = 'withdrawn'
  await current.journal().queuedMessages.insert({
    messageId,
    body: hostTestMessage(messageId),
    unattended: false,
    deliveryMode: 'queue',
    options: { serviceTier: 'default' },
    optionsAgent: 'codex'
  })
  turn.duringChange = async () => {
    await current.journal().queuedMessages.withdraw([messageId])
  }
  expect(await current.sendNow(messageId)).toMatchObject({ ok: false })
  expect(await current.journal().queuedMessages.get(messageId)).toMatchObject({
    state: 'withdrawn'
  })
  expect(await current.handoff(messageId)).toBeUndefined()
  expect(turn.tier).toBe('priority')
})

it('keeps the running speed when the journal refuses a direct steer', async () => {
  const { current, turn } = await runningSpeedTurn()
  const id = hostTestOperationId()
  const fields = { body: hostTestMessage('correction'), options: { serviceTier: 'default' } }
  const result = await current.host.send(QUEUED_RIG_CALLER, {
    ...fields,
    envelope: current.envelope(fields, 'agentSession.send', id),
    userSend: true,
    expectedEpoch: 'replaced'
  })
  expect(result).toMatchObject({
    ok: false,
    refusal: { details: { reason: 'continuationSuperseded' } }
  })
  expect(await current.submission(id)).toBeUndefined()
  expect(turn.tier).toBe('priority')
})

it('never changes speed when the direct send fails to commit its admission', async () => {
  const { current, turn } = await runningSpeedTurn()
  const journal = current.journal()
  const write = journal.write.bind(journal)
  const changes: string[] = []
  turn.duringChange = async () => {
    changes.push(turn.tier)
  }
  journal.write = async (operation, prepare) => {
    if (operation.kind === 'send-admission' && operation.codexTierTarget) {
      throw new Error('admission write failed')
    }
    return write(operation, prepare)
  }
  const { id, result } = current.send('correction', undefined, {
    carried: { serviceTier: 'default' }
  })
  expect(await result).toMatchObject({
    ok: false,
    refusal: { details: { reason: 'journalWriteFailed' } }
  })
  expect(changes).toEqual([])
  expect(turn.tier).toBe('priority')
  expect(await journal.queuedMessages.get(id)).toBeNull()
  expect(await current.submission(id)).toBeUndefined()
})

it('undoes a direct speed change when the selected card fails to commit its claim', async () => {
  const { current, turn } = await runningSpeedTurn()
  const journal = current.journal()
  const write = journal.write.bind(journal)
  let failed = false
  journal.write = async (operation, prepare) => {
    if (operation.kind === 'automatic-submission' && turn.tier === 'default') {
      failed = true
      throw new Error('claim write failed')
    }
    return write(operation, prepare)
  }
  const { id, result } = current.send('correction', undefined, {
    carried: { serviceTier: 'default' }
  })
  expect(await result).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
  await eventually(() => {
    expect(failed).toBe(true)
    expect(turn.tier).toBe('priority')
  })
  expect(await journal.queuedMessages.get(id)).toMatchObject({ state: 'waiting' })
  expect(await current.handoff(id)).toBeUndefined()
})

it('keeps the speed and one submission if a committed claim loses its reply', async () => {
  const { current, turn } = await runningSpeedTurn()
  const journal = current.journal()
  const write = journal.write.bind(journal)
  let lostReply = false
  journal.write = async (operation, prepare) => {
    const commit = await write(operation, prepare)
    if (operation.kind === 'automatic-submission' && turn.tier === 'default' && !lostReply) {
      lostReply = true
      throw new Error('reply lost after commit')
    }
    return commit
  }
  const { id, result } = current.send('correction', undefined, {
    carried: { serviceTier: 'default' }
  })
  expect(await result).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
  await eventually(() => expect(lostReply).toBe(true))
  await current.host.wakeQueuedMessages.andDeliver(SESSION)
  const linked = await journal.reads.input({ kind: 'linked-to', messageId: id })
  expect(linked.submissions).toHaveLength(1)
  expect(turn.tier).toBe('default')
  await current.settleRejected(await current.handoffId(id), 'declined')
  await eventually(() => expect(turn.tier).toBe('priority'))
})

it('keeps the new speed when an admitted composer steer passes through the drain', async () => {
  const { current, turn, finish } = await runningSpeedTurn()
  const { id, result } = current.send('correction', undefined, {
    carried: { serviceTier: 'default' }
  })
  expect(await result).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
  await eventually(async () =>
    expect(await current.handoff(id)).toMatchObject({
      options: { serviceTier: 'default' },
      handedOverAt: expect.any(Number)
    })
  )
  expect(turn.tier).toBe('default')
  await current.settleAccepted(await current.handoffId(id), 'correction')
  expect(turn.tier).toBe('default')
  await finish('success')
})

it('keeps a speed and new personality together when the turn had no personality', async () => {
  const { current, turn } = await runningSpeedTurn()
  const messageId = 'mixed'
  const options = { serviceTier: 'default', personality: 'pragmatic' }
  await current.journal().queuedMessages.insert({
    messageId,
    body: hostTestMessage(messageId),
    unattended: false,
    deliveryMode: 'queue',
    options,
    optionsAgent: 'codex'
  })
  expect(await current.sendNow(messageId)).toMatchObject({ ok: false })
  await expectWaitingCard(current, messageId)
  expect(await current.journal().queuedMessages.get(messageId)).toMatchObject({ options })
  expect(turn.tier).toBe('priority')
})

it('restores the original speed if Codex rejects a claimed composer correction', async () => {
  const { current, turn } = await runningSpeedTurn()
  current.dispatch.mockResolvedValueOnce({
    state: 'rejected',
    ...agentSessionFailureWords(
      agentSessionFailureFact('providerRejected', { neverReachedAgent: true }),
      { surface: 'rejection' }
    )
  })
  const { id, result } = current.send('rejected', undefined, {
    carried: { serviceTier: 'default' }
  })
  expect(await result).toMatchObject({ ok: true })
  await current.host.wakeQueuedMessages.andDeliver(SESSION)
  await eventually(async () =>
    expect(await current.handoff(id)).toMatchObject({ dispatchState: 'rejected' })
  )
  expect(turn.tier).toBe('priority')
})

it('steers a legacy Fast correction but keeps an explicit Standard selection authoritative', async () => {
  const { current, turn } = await runningSpeedTurn()
  turn.tier = 'default'
  const legacy = current.send('faster', undefined, { carried: { fastMode: 'true' } })
  expect(await legacy.result).toMatchObject({ ok: true })
  await current.host.wakeQueuedMessages.andDeliver(SESSION)
  await eventually(async () =>
    expect(await current.handoff(legacy.id)).toMatchObject({ handedOverAt: expect.any(Number) })
  )
  expect(turn.tier).toBe('priority')
  await current.settleAccepted(await current.handoffId(legacy.id), 'faster')
  const explicit = current.send('normal', undefined, {
    carried: { fastMode: 'true', serviceTier: 'default' }
  })
  expect(await explicit.result).toMatchObject({ ok: true })
  await current.host.wakeQueuedMessages.andDeliver(SESSION)
  await eventually(async () =>
    expect(await current.handoff(explicit.id)).toMatchObject({ handedOverAt: expect.any(Number) })
  )
  expect(turn.tier).toBe('default')
})

it('keeps Send now reversible through admission until a late rejection', async () => {
  const { current, turn } = await runningSpeedTurn()
  const { id, result } = current.send('late refusal', 'queue-if-active', {
    carried: { serviceTier: 'default' }
  })
  expect(await result).toMatchObject({ ok: true })
  expect(await current.sendNow(id)).toMatchObject({ ok: true })
  await current.host.wakeQueuedMessages.andDeliver(SESSION)
  expect(turn.tier).toBe('default')
  await current.settleRejected(await current.handoffId(id), 'declined')
  await eventually(() => expect(turn.tier).toBe('priority'))
})

it('preserves a new composer correction during recovery without promoting ordinary mail', async () => {
  const { current, turn } = await runningSpeedTurn()
  turn.duringChange = async () => {
    turn.unknown = true
  }
  const first = current.send('timed out', undefined, { carried: { serviceTier: 'default' } })
  await first.result
  await current.host.wakeQueuedMessages.andDeliver(SESSION)
  await expectWaitingCard(current, first.id)
  const options = { carried: { serviceTier: 'priority' } }
  const queued = current.send('later', 'queue-if-active', options)
  await queued.result
  const correction = current.send('same speed', undefined, options)
  expect(await correction.result).toMatchObject({ ok: true })
  await current.host.wakeQueuedMessages.andDeliver(SESSION)
  expect(await current.handoff(correction.id)).toBeUndefined()
  expect(await current.journal().queuedMessages.get(correction.id)).toMatchObject({
    state: 'waiting',
    deliveryMode: 'steer'
  })
  turn.recover?.()
  await eventually(async () =>
    expect(await current.handoff(correction.id)).toMatchObject({ handedOverAt: expect.any(Number) })
  )
  await current.settleAccepted(await current.handoffId(correction.id), 'same-speed')
  await current.host.wakeQueuedMessages.andDeliver(SESSION)
  const linked = await current
    .journal()
    .reads.input({ kind: 'linked-to', messageId: correction.id })
  expect(linked.submissions).toHaveLength(1)
  await expectWaitingCard(current, first.id)
  await expectWaitingCard(current, queued.id)
})

it('hands off a queued speed change once, only after Codex confirms it for the running turn', async () => {
  const { current, turn, finish } = await runningSpeedTurn()
  turn.allowChange = false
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

  turn.allowChange = true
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

it('does not change speed for a composer correction deleted while the opener still holds the drain', async () => {
  const { current, turn } = await runningSpeedTurn(true)
  const { id, result } = current.send('withdraw this correction', undefined, {
    carried: { serviceTier: 'default' }
  })
  expect(await result).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
  await current.host.wakeQueuedMessages.andDeliver(SESSION)
  expect(turn.tier).toBe('priority')
  expect(await current.deleteQueued(id)).toMatchObject({ ok: true, value: { deleted: true } })
  expect(await current.handoff(id)).toBeUndefined()
  expect(turn.tier).toBe('priority')
})

it('rolls back a composer tier change if its selected card disappears before the claim', async () => {
  const { current, turn } = await runningSpeedTurn()
  turn.duringChange = async () => {
    await current.journal().queuedMessages.withdraw([id])
    // A second selection must not judge the next card against the abandoned speed.
    await current.journal().queuedMessages.insert({
      messageId: 'next',
      body: hostTestMessage('next'),
      unattended: false,
      deliveryMode: 'steer',
      options: { serviceTier: 'priority' },
      optionsAgent: 'codex'
    })
  }
  const { id, result } = current.send('withdraw during update', undefined, {
    carried: { serviceTier: 'default' }
  })
  expect(await result).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
  await current.host.wakeQueuedMessages.andDeliver(SESSION)
  expect(await current.journal().queuedMessages.get(id)).toMatchObject({ state: 'withdrawn' })
  await eventually(async () =>
    expect(await current.handoff('next')).toMatchObject({ handedOverAt: expect.any(Number) })
  )
  expect(await current.handoff(id)).toBeUndefined()
  expect(turn.tier).toBe('priority')
})

it('preserves an independent steer through a timeout and delivers it once when the tier recovers', async () => {
  const { current, turn } = await runningSpeedTurn()
  const messageId = 'independent'
  turn.duringChange = async () => {
    turn.unknown = true
    await current.journal().queuedMessages.insert({
      messageId,
      body: hostTestMessage(messageId),
      unattended: false,
      deliveryMode: 'steer',
      options: { serviceTier: 'priority' },
      optionsAgent: 'codex'
    })
  }
  const { id, result } = current.send('timed out', undefined, {
    carried: { serviceTier: 'default' }
  })
  expect(await result).toMatchObject({ ok: true })
  await current.host.wakeQueuedMessages.andDeliver(SESSION)
  await expectWaitingCard(current, id)
  expect(await current.handoff(messageId)).toBeUndefined()
  expect(await current.journal().queuedMessages.get(messageId)).toMatchObject({
    state: 'waiting',
    deliveryMode: 'steer'
  })
  turn.recover?.()
  await eventually(async () =>
    expect(await current.journal().queuedMessages.get(messageId)).toMatchObject({
      state: 'dispatched'
    })
  )
  await eventually(async () =>
    expect(await current.handoff(messageId)).toMatchObject({ handedOverAt: expect.any(Number) })
  )
  const linked = await current.journal().reads.input({ kind: 'linked-to', messageId })
  expect(linked.submissions).toHaveLength(1)
  await expectWaitingCard(current, id)
})
