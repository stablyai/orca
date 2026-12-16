import { beginBotSwitch, openBotSwitchJournal } from '../../../../bots/bot-switch-journal'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { queueBatchCompatibility } from '../../../../../shared/agent-session/view/structured-agent-session-queue-batch'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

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

it('keeps the same queued card for retry when a bot switch blocks Send Now', async () => {
  const { current, messageId } = await queueCodexPick(async () => codexHome)
  await openBotSwitchJournal(current.store, current.root)
  const batch = await beginBotSwitch(current.store, 'bot', [
    { session: SESSION, provider: 'claude', before: null, planned: null }
  ])
  expect(batch).toBeTruthy()
  const before = await card(current, messageId)
  expect(await current.sendNow(messageId)).toMatchObject({
    ok: false,
    refusal: { details: { reason: 'botSwitchPending' } }
  })
  expect(await card(current, messageId)).toEqual(before)
  await batch!.finish(true)
  expect(await current.sendNow(messageId)).toMatchObject({ ok: true })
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
