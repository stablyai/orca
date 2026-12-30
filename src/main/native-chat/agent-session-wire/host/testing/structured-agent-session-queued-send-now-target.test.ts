import { afterEach, expect, it, vi } from 'vitest'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { publishedQueue } from './structured-agent-session-usage-limit-relaunched-chat.test-fixture'
import { stageTarget } from './structured-agent-session-staged-target.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'
import {
  eventually,
  type RigSendOptions
} from './structured-agent-session-queued-message-rig-provider.test-fixture'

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

it("sends limit-held mail once on the staged agent, never past an open task or the old agent's limit", async () => {
  let taskOpen = false
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async () => codexHome,
      hasOpenDispatch: () => taskOpen
    }
  })
  rig = current
  await current.settleAccepted(await current.workingSend(), 'first')
  await appendUsageLimitedTurn(current.journal(), {
    fence: current.store.getRecord(SESSION)!.lease.runtimeFence,
    resetsAt: NOW + 3_600_000
  })
  const mail: RigSendOptions = {
    internal: true,
    from: {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'mail-notice', mailbox: 'fixture', dispatchId: null, messages: [] }
    }
  }
  const queued = await current.send('Please recover', 'queue-if-active', mail).result
  if (!queued.ok || !('queued' in queued.value)) {
    throw new Error('expected the mail to queue behind the limit')
  }
  const { messageId } = queued.value.queued
  await current.send('Keep this model', 'queue-if-active', {
    ...mail,
    carried: { model: 'claude-opus-4-8' }
  }).result
  const { messages } = await publishedQueue(current.host)
  expect(messages.map((message) => message.unpickedAgentMail)).toEqual([true, undefined])
  await current.deleteQueued(messages[1]!.messageId)
  const before = current.dispatch.mock.calls.length

  expect(await current.sendNow(messageId)).toMatchObject({
    ok: false,
    refusal: { details: { reason: 'usageLimitReached' } }
  })
  expect(
    await stageTarget(current, { agent: 'codex', options: { model: 'gpt-6.2-sol' } })
  ).toMatchObject({ ok: true })
  taskOpen = true
  expect(await current.sendNow(messageId)).toMatchObject({
    ok: false,
    refusal: { details: { reason: 'workerTaskOpen' } }
  })
  expect(await card(current, messageId)).toMatchObject({ state: 'waiting' })
  expect(current.dispatch.mock.calls).toHaveLength(before)

  taskOpen = false
  expect(await current.sendNow(messageId)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.store.getRecord(SESSION)).toMatchObject({
    provider: 'codex',
    options: { model: 'gpt-6.2-sol' }
  })
  expect(await card(current, messageId)).toMatchObject({ state: 'dispatched' })
})
