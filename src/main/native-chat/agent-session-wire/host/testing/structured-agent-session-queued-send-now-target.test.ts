import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { queueBatchCompatibility } from '../../../../../shared/agent-session/view/structured-agent-session-queue-batch'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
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

it('rejects a queued send if the account becomes unavailable before delivery', async () => {
  let available = true
  const current = await createQueuedMessageTestRig({
    hostDeps: {
      turnContext: {
        plan: async () => null,
        assertSessionAccount: async () => {
          if (!available) {
            throw new Error('Profile removed')
          }
        }
      }
    }
  })
  rig = current
  const running = await current.workingSend()
  const { id, result } = current.send('queued', 'queue-if-active')
  expect(await result).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
  available = false
  current.dispatch.mockClear()
  await current.settleAccepted(running, 'running')
  await eventually(async () => {
    expect((await current.handoff(id))?.dispatchState).toBe('rejected')
  })
  expect(current.dispatch).not.toHaveBeenCalled()
})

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
