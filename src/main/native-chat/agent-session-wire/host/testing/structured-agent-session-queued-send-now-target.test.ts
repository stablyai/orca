import { afterEach, expect, it, vi } from 'vitest'
import { installManagedPolicy } from '../../../../../shared/orca-profiles/managed-device-policy'
import { parseRawManagedPolicy } from '../../../../../shared/orca-profiles/orca-managed-policy'
import { openBatchTurn } from './structured-agent-session-queue-batch.test-fixture'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { queueBatchCompatibility } from '../../../../../shared/agent-session/view/structured-agent-session-queue-batch'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { stageTarget } from './structured-agent-session-staged-target.test-fixture'

const gate = vi.hoisted(() => ({ released: true }))
vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => gate.released })
)

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  installManagedPolicy({ status: 'none' })
  gate.released = true
  await rig?.dispose()
  rig = undefined
})

const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

async function queueCodexPick(
  resolveSwitchAccountHome: () => Promise<typeof codexHome>
): Promise<{ current: QueuedMessageTestRig; running: string; messageId: string }> {
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: { isProviderSwitchReleased: () => gate.released, resolveSwitchAccountHome }
  })
  rig = current
  const running = await current.workingSend()
  // The card also carries the outgoing Claude model, which must never reach Codex.
  const queued = await current.send('Run this on Codex', 'queue-if-active', {
    carried: { model: 'claude-opus-4-8' },
    targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
  }).result
  if (!queued.ok || !('queued' in queued.value)) {
    throw new Error('expected the pick to queue')
  }
  return { current, running, messageId: queued.value.queued.messageId }
}

function runtimeFence(current: QueuedMessageTestRig) {
  return current.store.getRecord(SESSION)!.lease.runtimeFence
}

// A non-modelUnavailable open failure on a rested Claude session returns the card for Retry.
async function returnFailedClaudeSend(
  text: string
): Promise<{ current: QueuedMessageTestRig; id: string }> {
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      isProviderSwitchReleased: () => gate.released,
      resolveSwitchAccountHome: async () => codexHome
    }
  })
  rig = current
  await current.host.serialize(SESSION, () =>
    current.host.collaboratorsForTests().lifetime.stopAgent(SESSION, {
      cause: 'evict',
      resting: true
    })
  )
  vi.spyOn(current.adapter, 'open').mockRejectedValueOnce(new Error('temporary open failure'))
  const { id } = current.send(text, undefined, {
    carried: { model: 'claude-opus-4-8' },
    fence: runtimeFence(current)
  })
  await eventually(async () => expect(await card(current, id)).toMatchObject({ state: 'returned' }))
  return { current, id }
}

function card(current: QueuedMessageTestRig, messageId: string) {
  return current.host
    .collaboratorsForTests()
    .sessions.get(SESSION)!
    .journal.queuedMessages.get(messageId)
}

async function dividers(current: QueuedMessageTestRig) {
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  return page.ok
    ? page.page.items.filter(
        (item) =>
          item.body.kind === 'status' &&
          item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
      )
    : []
}

it('retries a held pick on its own agent, switching first', async () => {
  let signedIn = false
  const { current, running, messageId } = await queueCodexPick(async () => {
    if (!signedIn) {
      throw new Error('not signed in')
    }
    return codexHome
  })
  await current.settleAccepted(running, 'running')
  await eventually(async () =>
    expect(await card(current, messageId)).toMatchObject({
      state: 'returned'
    })
  )
  const before = current.dispatch.mock.calls.length

  signedIn = true
  expect(await current.sendNow(messageId)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  expect(await dividers(current)).toHaveLength(1)
  expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('gpt-6.2-sol')
})

it.each(['model', 'effort', 'other agent', 'starting child'])(
  'refuses a restricted deferred Send (%s) without consuming the card or ending the turn',
  async (reason) => {
    installManagedPolicy(parseRawManagedPolicy({ disableUnattendedAgents: true }, 'macos-mdm'))
    const current = await createQueuedMessageTestRig({
      agent: reason === 'other agent' ? 'claude' : undefined,
      restartable: true,
      reportsModel: 'gpt-6.2-sol',
      reportsEffort: 'low',
      hostDeps: {
        isProviderSwitchReleased: () => true,
        resolveSwitchAccountHome: async () => codexHome
      }
    })
    rig = current
    const finish = await openBatchTurn(current)
    const { id, result } = current.send('Save this for later', 'queue-if-active', {
      ...(reason === 'model' && { carried: { model: 'gpt-6.3-luna' } }),
      ...(reason === 'effort' && { carried: { effort: 'high' } }),
      ...(reason === 'other agent' && { targetSelection: { agent: 'codex' } })
    })
    expect(await result).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
    const child = current.host.collaboratorsForTests().sessions.get(SESSION)!.child!
    if (reason === 'starting child') {
      child.phase = 'starting'
    }
    const before = await card(current, id)
    expect(before).toMatchObject({ deliveryMode: 'queue', state: 'waiting' })
    const press = hostTestOperationId()
    expect(await current.sendNow(id, press)).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_invalid', details: { reason: 'turnActive' } }
    })
    expect(await card(current, id)).toEqual(before)
    expect(await current.submission(press)).toBeUndefined()
    expect(await current.queuePause()).toBeNull()
    expect(current.interruptTurn).not.toHaveBeenCalled()
    expect(current.cancelTurn).not.toHaveBeenCalled()

    child.phase = 'ready'
    await finish('success')
    await current.host.wakeQueuedMessages.andDeliver(SESSION)
    expect(await current.handoff(id)).toBeUndefined()
    expect(await current.sendNow(id)).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(2))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    if (reason === 'model') {
      expect(current.dispatch.mock.calls[1]![0].executionOptions?.model).toBe('gpt-6.3-luna')
    }
  }
)

it('still steers an immediately deliverable restricted card once, including on replay', async () => {
  installManagedPolicy(parseRawManagedPolicy({ disableUnattendedAgents: true }, 'macos-mdm'))
  const current = (rig = await createQueuedMessageTestRig())
  const finish = await openBatchTurn(current)
  const { id, result } = current.send('Steer now', 'queue-if-active')
  expect(await result).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
  const press = hostTestOperationId()
  const sent = { ok: true, value: { clientMessageId: press, submission: { queuedMessageId: id } } }
  expect(await current.sendNow(id, press)).toMatchObject({ ...sent, replayed: false })
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(2))
  expect((await current.host.currentWork(SESSION))?.activeTurnId()).toBe('running-turn')
  expect(await current.sendNow(id, press)).toMatchObject({ ...sent, replayed: true })
  await current.settleAccepted(press, 'steer')
  const draft = hostTestOperationId()
  await current.journal().queuedMessages.insert({
    messageId: draft,
    body: hostTestMessage('Unattended draft'),
    unattended: true,
    deliveryMode: 'queue'
  })
  await finish('success')
  await current.host.wakeQueuedMessages.andDeliver(SESSION)
  expect(await current.handoff(draft)).toBeUndefined()
  expect(current.dispatch).toHaveBeenCalledTimes(2)
})

it('defers an unrestricted model change and delivers it once the turn ends', async () => {
  const current = (rig = await createQueuedMessageTestRig({ reportsModel: 'gpt-6.2-sol' }))
  const finish = await openBatchTurn(current)
  const { id, result } = current.send('New model', 'queue-if-active', {
    carried: { model: 'gpt-6.3-luna' }
  })
  expect(await result).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
  expect(await current.sendNow(id)).toMatchObject({
    ok: true,
    value: { queued: { messageId: id } }
  })
  expect(await card(current, id)).toMatchObject({ deliveryMode: 'steer' })
  expect(await current.handoff(id)).toBeUndefined()
  await finish('success')
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(2))
  expect(current.dispatch.mock.calls[1]![0].executionOptions?.model).toBe('gpt-6.3-luna')
})

it('never steers a pick into the running turn; it switches once the turn ends', async () => {
  const { current, running, messageId } = await queueCodexPick(async () => codexHome)
  const before = current.dispatch.mock.calls.length

  expect(await current.sendNow(messageId)).toMatchObject({
    ok: true,
    value: { queued: { messageId } }
  })
  expect(await card(current, messageId)).toMatchObject({ deliveryMode: 'queue', state: 'waiting' })
  expect(current.dispatch.mock.calls).toHaveLength(before)

  await current.settleAccepted(running, 'running')
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
})

it('splits Send all where the target agent changes', () => {
  const row = (targetSelection?: { agent: string }) => ({
    body: {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'hi' }]
    },
    holdReason: null,
    queuedAt: null,
    ...(targetSelection ? { targetSelection } : {})
  })
  const r1 = row()
  const r2 = row({ agent: 'claude' })
  const r3 = row({ agent: 'codex' })
  expect(queueBatchCompatibility([r1, r2], 'claude', true)).toMatchObject({
    runs: [{ cards: [r1, r2], options: null }]
  })
  expect(queueBatchCompatibility([r1, r3], 'claude', true)).toMatchObject({
    runs: [
      { cards: [r1], options: null },
      { cards: [r3], options: null, targetSelection: { agent: 'codex' } }
    ]
  })
  // Unreleased, picks are ignored, so Send all batches into one run exactly as before.
  expect(queueBatchCompatibility([r1, r3], 'claude', false)).toMatchObject({
    runs: [{ cards: [r1, r3], options: null }]
  })
})

it('sends a saved picked card now with its own options once switching is off, as before picks', async () => {
  const { current, running, messageId } = await queueCodexPick(async () => {
    throw new Error('not signed in')
  })
  await current.settleAccepted(running, 'running')
  await eventually(async () =>
    expect(await card(current, messageId)).toMatchObject({
      state: 'returned'
    })
  )
  const before = current.dispatch.mock.calls.length

  gate.released = false
  expect(await current.sendNow(messageId)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('claude-opus-4-8')
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
})

it('uses the newly switched provider and model when retrying a returned Claude card after switching to Codex', async () => {
  const { current, id } = await returnFailedClaudeSend('Retry me on Codex')

  // Switch from Claude to Codex in the composer (stages targetSelection on the session), then Retry.
  const staged = await stageTarget(current, { agent: 'codex', options: { model: 'gpt-6.2-sol' } })
  expect(staged).toMatchObject({ ok: true })

  const before = current.dispatch.mock.calls.length
  expect(await current.sendNow(id)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('gpt-6.2-sol')
})

it('uses the newly selected same-provider model when retrying a returned card after a non-modelUnavailable failure', async () => {
  const { current, id } = await returnFailedClaudeSend('Retry me on Sonnet')

  await current.store.replaceSessionOptions({
    sessionId: SESSION,
    fence: runtimeFence(current),
    options: { model: 'claude-sonnet-5-5' },
    now: NOW + 1_000
  })

  const before = current.dispatch.mock.calls.length
  expect(await current.sendNow(id)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('claude-sonnet-5-5')
})

it('refuses retrying a returned Codex card after a model switch while a turn is active instead of returning a no-op queued receipt', async () => {
  const current = await createQueuedMessageTestRig({
    restartable: true,
    hostDeps: { isProviderSwitchReleased: () => gate.released }
  })
  rig = current

  // Create a returned Codex card, then start an active turn on the old model and switch the session model.
  const first = await current.workingSend({ carried: { model: 'gpt-6.2-sol' } })
  const queuedCard = await current.send('Returned Codex card', 'queue-if-active', {
    carried: { model: 'gpt-6.2-sol' },
    targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
  }).result
  if (!queuedCard.ok || !('queued' in queuedCard.value)) {
    throw new Error('expected the Codex card to queue')
  }
  const returnedId = queuedCard.value.queued.messageId
  await current.host
    .collaboratorsForTests()
    .sessions.get(SESSION)!
    .journal.queuedMessages.returnStopped([returnedId])
  expect(await card(current, returnedId)).toMatchObject({ state: 'returned' })

  await current.store.replaceSessionOptions({
    sessionId: SESSION,
    fence: runtimeFence(current),
    options: { model: 'gpt-6.3-luna' },
    now: NOW + 1_000
  })

  // While the old-model turn is still active, retrying the returned card on the new model must refuse cleanly.
  expect(await current.sendNow(returnedId)).toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_invalid',
      message: 'Send this message again once the current turn ends.'
    }
  })

  // Once the active turn ends, retrying succeeds and dispatches with the switched model.
  const before = current.dispatch.mock.calls.length
  await current.settleAccepted(first, 'running')
  expect(await current.sendNow(returnedId)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('gpt-6.3-luna')
})
