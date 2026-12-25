import { afterEach, expect, it, vi } from 'vitest'
import { QueuedMessageSendParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import { QUEUE_BATCH_BLOCK_COPY } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import {
  QUEUED_RIG_CALLER,
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { openBatchTurn } from './structured-agent-session-queue-batch.test-fixture'
import { leaveUnfinishedWork } from './structured-agent-session-leftover-settlement.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

async function speedTurn(serviceTier = 'priority') {
  const active = { serviceTier, model: 'model', effort: 'high' }
  const current = await createQueuedMessageTestRig({
    wrapAdapter: (adapter) => ({
      ...adapter,
      captureMessageSteeringInputs: () => ({
        kind: 'codex',
        compiler: { active, activeInput: active, defaults: {} }
      })
    })
  })
  rig = current
  const finish = await openBatchTurn(current)
  async function queue(options: Record<string, string>) {
    const { id, result } = current.send('Leave the API alone', 'queue-if-active', {
      carried: options
    })
    expect(await result).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
    return id
  }
  async function offer(id: string) {
    const result = await current.sendNow(id)
    if (
      result.ok ||
      result.refusal.code !== 'agent_session_operation_invalid' ||
      !result.refusal.queuedSpeed
    ) {
      throw new Error('expected a speed choice')
    }
    expect(result.refusal.message).toBe(QUEUE_BATCH_BLOCK_COPY.settings)
    return result.refusal.queuedSpeed
  }
  function confirm(
    messageId: string,
    currentSpeedKey: string,
    operationId = hostTestOperationId(),
    expectedBodyFingerprint?: string
  ) {
    const fields = { messageId, currentSpeedKey, expectedBodyFingerprint }
    const params = QueuedMessageSendParams.parse({
      envelope: current.envelope(fields, 'agentSession.queuedMessageSend', operationId),
      ...fields
    })
    return current.host.queuedMessageSend(QUEUED_RIG_CALLER, params)
  }
  return { current, active, finish, queue, offer, confirm }
}

async function heldSpeedChoice() {
  const turn = await speedTurn()
  const id = hostTestOperationId()
  const cards = turn.current.journal().queuedMessages
  await cards.insert({
    messageId: id,
    body: hostTestMessage('Leave the API alone'),
    unattended: false,
    deliveryMode: 'queue',
    options: { serviceTier: 'default' },
    optionsAgent: 'codex',
    holdReason: 'provider_switch'
  })
  const { key } = await turn.offer(id)
  return { ...turn, cards, id, key }
}

it('keeps an unconfirmed speed choice paused across the turn boundary and a queue drain', async () => {
  const { current, id, key, cards, finish, confirm } = await heldSpeedChoice()
  const paused = [{ messageId: id, state: 'waiting', paused: true }]
  expect(await current.drafts()).toEqual(paused)
  await finish('success')
  await current.host.wakeQueuedMessages.andDeliver(SESSION)
  expect(await current.drafts()).toEqual(paused)
  expect(await confirm(id, key)).toMatchObject({ ok: false })
  expect(await current.handoff(id)).toBeUndefined()
  expect(await cards.get(id)).toMatchObject({
    holdReason: 'provider_switch',
    consumedAs: null,
    options: { serviceTier: 'default' }
  })
})

it('only consumes a held speed choice on a valid confirmation and replays it once', async () => {
  const { current, id, key, confirm, cards } = await heldSpeedChoice()
  const invalid = (key[0] === 'a' ? 'b' : 'a') + key.slice(1)
  expect(await confirm(id, invalid)).toMatchObject({ ok: false })
  expect(await cards.get(id)).toMatchObject({ holdReason: 'provider_switch', state: 'waiting' })
  const op = hostTestOperationId()
  expect(await confirm(id, key, op)).toMatchObject({ ok: true })
  expect(await confirm(id, key, op)).toMatchObject({ ok: true, replayed: true })
  await eventually(async () =>
    expect(await current.handoff(id)).toMatchObject({
      options: { serviceTier: 'priority' },
      handedOverAt: expect.any(Number)
    })
  )
  expect(await cards.get(id)).toMatchObject({ state: 'dispatched', holdReason: null })
  const linked = await current.journal().reads.input({ kind: 'linked-to', messageId: id })
  expect(linked.submissions).toHaveLength(1)
})

it('invalidates the offer if another window resumes the held card', async () => {
  const { current, id, key, confirm, cards } = await heldSpeedChoice()
  await cards.steerWhenReady(id, true)
  expect(await confirm(id, key)).toMatchObject({ ok: false })
  expect(await current.handoff(id)).toBeUndefined()
})

it.each([
  ['priority', 'default', 'fast'],
  ['default', 'priority', 'standard']
])(
  'uses %s only for an explicitly confirmed live send instead of %s',
  async (running, selected, label) => {
    const { current, queue, offer, confirm } = await speedTurn(running)
    const id = await queue({ serviceTier: selected, effort: 'high' })
    const choice = await offer(id)
    expect(choice.current).toBe(label)
    expect(await current.handoff(id)).toBeUndefined()
    const operationId = hostTestOperationId()
    expect(await confirm(id, choice.key, operationId)).toMatchObject({ ok: true })
    expect(await confirm(id, choice.key, operationId)).toMatchObject({ ok: true, replayed: true })
    await eventually(async () =>
      expect(await current.handoff(id)).toMatchObject({
        options: { serviceTier: running, effort: 'high' },
        handedOverAt: expect.any(Number)
      })
    )
    expect(current.dispatch.mock.calls.at(-1)?.[0].liveTurnId).toBe('running-turn')
    const linked = await current.journal().reads.input({ kind: 'linked-to', messageId: id })
    expect(linked.submissions).toHaveLength(1)
    expect(await current.journal().queuedMessages.get(id)).toMatchObject({
      options: { serviceTier: selected }
    })
  }
)

it('requeues a confirmed card if the provider is replaced before handover on the same turn', async () => {
  const { current, queue, offer, confirm } = await speedTurn()
  const id = await queue({ serviceTier: 'default' })
  const { key } = await offer(id)
  const session = current.host.collaboratorsForTests().sessions.get(SESSION)!
  const child = session.child!
  const { reads } = session.journal
  const readOptions = reads.messageOptions.bind(reads)
  // Swap after the loop selects the submission but before it can start handover.
  vi.spyOn(reads, 'messageOptions').mockImplementationOnce(async (messageId) => {
    const options = await readOptions(messageId)
    session.child = { ...child, generation: 'replacement' }
    return options
  })
  const op = hostTestOperationId()
  expect(await confirm(id, key, op)).toMatchObject({ ok: true })
  await eventually(async () => {
    expect(await current.submission(op)).toMatchObject({
      dispatchState: 'rejected',
      rejection: { neverReachedAgent: true }
    })
  })
  expect(session.child?.generation).toBe('replacement')
  expect((await current.submission(op))?.handedOverAt).toBeUndefined()
  expect(await current.drafts()).toEqual([{ messageId: id, state: 'waiting' }])
  expect(await current.journal().queuedMessages.get(id)).toMatchObject({
    consumedAs: null,
    options: { serviceTier: 'default' }
  })
  expect(await confirm(id, key)).toMatchObject({
    ok: false,
    refusal: { message: QUEUE_BATCH_BLOCK_COPY.changed }
  })
})

it('accepts only one racing confirmation and replays only its own receipt', async () => {
  const { current, queue, offer, confirm } = await speedTurn()
  const id = await queue({ serviceTier: 'default' })
  const { key } = await offer(id)
  const operations = [hostTestOperationId(), hostTestOperationId()]
  const results = await Promise.all(operations.map((op) => confirm(id, key, op)))
  const winner = results.findIndex((result) => result.ok)
  expect(results.filter((result) => result.ok)).toHaveLength(1)
  expect(results[1 - winner]).toMatchObject({
    ok: false,
    refusal: { message: QUEUE_BATCH_BLOCK_COPY.changed }
  })
  const accepted = { ok: true, value: { clientMessageId: operations[winner] } }
  expect(await confirm(id, key, operations[winner])).toMatchObject({ ...accepted, replayed: true })
  expect(await current.sendNow(id)).toMatchObject(accepted)
  const linked = await current.journal().reads.input({ kind: 'linked-to', messageId: id })
  expect(linked.submissions).toHaveLength(1)
})

it('rejects a late confirmation after the queue delivers at the selected speed', async () => {
  const { current, queue, offer, finish, confirm } = await speedTurn()
  const id = await queue({ serviceTier: 'default' })
  const { key } = await offer(id)
  await current.host.wakeQueuedMessages.andDeliver(SESSION)
  expect(await current.handoff(id)).toBeUndefined()
  await finish('success')
  await eventually(async () =>
    expect(await current.handoff(id)).toMatchObject({
      options: { serviceTier: 'default' },
      handedOverAt: expect.any(Number)
    })
  )
  expect(await confirm(id, key)).toMatchObject({
    ok: false,
    refusal: { message: QUEUE_BATCH_BLOCK_COPY.changed }
  })
  const linked = await current.journal().reads.input({ kind: 'linked-to', messageId: id })
  expect(linked.submissions).toHaveLength(1)
})

it('rejects a confirmation for a different card or changed turn settings', async () => {
  const { current, queue, offer, confirm, active } = await speedTurn()
  const id = await queue({ serviceTier: 'default' })
  const other = await queue({ serviceTier: 'default' })
  const { key } = await offer(id)
  expect(await confirm(other, key)).toMatchObject({ ok: false })
  active.serviceTier = 'default'
  expect(await confirm(id, key)).toMatchObject({ ok: false })
  expect(await current.handoff(id)).toBeUndefined()
  expect(await current.handoff(other)).toBeUndefined()
})

it('rejects the same card on a replacement turn even when the speed and fence match', async () => {
  const { current, queue, offer, confirm } = await speedTurn()
  const id = await queue({ serviceTier: 'default' })
  const { key } = await offer(id)
  await leaveUnfinishedWork(current)
  expect(await confirm(id, key)).toMatchObject({
    ok: false,
    refusal: { message: QUEUE_BATCH_BLOCK_COPY.changed }
  })
  expect(await current.handoff(id)).toBeUndefined()
  expect((await offer(id)).key).not.toBe(key)
})

it('requires a new decision after a queued correction is edited', async () => {
  const { current, queue, offer, confirm } = await speedTurn()
  const id = await queue({ fastMode: 'false' })
  const { key } = await offer(id)
  const cards = current.journal().queuedMessages
  const row = (await cards.get(id))!
  expect(
    await cards.update({
      messageId: id,
      expectedBodyFingerprint: row.fingerprint,
      text: 'A different correction'
    })
  ).toMatchObject({ status: 'updated' })
  expect(await confirm(id, key)).toMatchObject({
    ok: false,
    refusal: { message: QUEUE_BATCH_BLOCK_COPY.changed }
  })
  expect(await current.handoff(id)).toBeUndefined()
  expect(await cards.get(id)).toMatchObject({ state: 'waiting' })
})

it('requires both the reviewed text and the speed confirmation to match after a second window edits', async () => {
  const { current, queue, offer, confirm } = await speedTurn()
  const id = await queue({ serviceTier: 'default' })
  const cards = current.journal().queuedMessages
  const before = (await cards.get(id))!.fingerprint
  const oldChoice = await offer(id)
  const edit = { messageId: id, expectedBodyFingerprint: before, text: 'Only change the tests' }
  expect(
    await current.host.queuedMessageUpdate(
      { callerKey: 'window-2' },
      {
        ...edit,
        envelope: current.envelope(edit, 'agentSession.queuedMessageUpdate', hostTestOperationId())
      }
    )
  ).toMatchObject({ ok: true, value: { status: 'updated' } })
  const after = (await cards.get(id))!.fingerprint
  const fresh = await offer(id)
  expect(await confirm(id, fresh.key, hostTestOperationId(), before)).toMatchObject({ ok: false })
  expect(await confirm(id, oldChoice.key, hostTestOperationId(), after)).toMatchObject({
    ok: false
  })
  expect(await current.handoff(id)).toBeUndefined()
  const op = hostTestOperationId()
  expect(await confirm(id, fresh.key, op, after)).toMatchObject({ ok: true })
  expect(await confirm(id, fresh.key, op, after)).toMatchObject({ ok: true, replayed: true })
  const linked = await current.journal().reads.input({ kind: 'linked-to', messageId: id })
  expect(linked.submissions).toHaveLength(1)
})

it('only offers the speed exception when all other controls match and both tiers are known', async () => {
  const { current, queue, offer } = await speedTurn()
  const mismatches: Record<string, string>[] = [
    { serviceTier: 'default', effort: 'medium' },
    { serviceTier: 'default', personality: 'pragmatic' },
    { serviceTier: 'flex' }
  ]
  for (const options of mismatches) {
    const id = await queue(options)
    const result = await current.sendNow(id)
    expect(result).toMatchObject({
      ok: false,
      refusal: { message: QUEUE_BATCH_BLOCK_COPY.settings }
    })
    expect(result).not.toHaveProperty('refusal.queuedSpeed')
    expect(await current.handoff(id)).toBeUndefined()
  }
  expect((await offer(await queue({ serviceTier: 'default' }))).current).toBe('fast')
})
