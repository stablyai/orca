import { afterEach, expect, it, vi } from 'vitest'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  hostTestOperationId,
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
  '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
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
  // Mail only follows the staged switch, so its turn may still move on a usage limit.
  expect(await current.submission(await current.handoffId(messageId))).toMatchObject({
    defaultTarget: true
  })
})

function runtimeFence(current: QueuedMessageTestRig) {
  return current.store.getRecord(SESSION)!.lease.runtimeFence
}

async function restClaudeWithOpenFailure(): Promise<QueuedMessageTestRig> {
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
  return current
}

async function returnFailedClaudeSend(
  text: string,
  targetSelection?: { agent: 'claude' | 'codex' }
): Promise<{ current: QueuedMessageTestRig; id: string }> {
  const current = await restClaudeWithOpenFailure()
  const { id } = current.send(text, undefined, {
    carried: { model: 'claude-opus-4-8' },
    fence: runtimeFence(current),
    ...(targetSelection ? { targetSelection } : {})
  })
  await eventually(async () => expect(await card(current, id)).toMatchObject({ state: 'returned' }))
  return { current, id }
}

it('keeps a retried card’s bare own-agent target as no pick once the chat’s model joins it', async () => {
  const { current, id } = await returnFailedClaudeSend('Retry me as I was', { agent: 'claude' })
  const operationId = hostTestOperationId()
  expect(await current.sendNow(id, operationId)).toMatchObject({ ok: true })
  const submission = await current.submission(operationId)
  expect(submission?.targetSelection).toMatchObject({
    agent: 'claude',
    options: { model: 'claude-opus-4-8' }
  })
  expect(submission).toMatchObject({ defaultTarget: true })
})

it('keeps a retried switch as the person’s pick', async () => {
  const { current, id } = await returnFailedClaudeSend('Retry me on Codex', { agent: 'codex' })
  expect(await card(current, id)).toMatchObject({
    targetSelection: { agent: 'codex' },
    personPick: true
  })
})

it('still counts a queued switch as a pick when an earlier card moved the chat there first', async () => {
  const { current, running, messageId: first } = await queueCodexPick(async () => codexHome)
  const second = await current.send('And this on Codex', 'queue-if-active', {
    targetSelection: { agent: 'codex' }
  }).result
  if (!second.ok || !('queued' in second.value)) {
    throw new Error('expected the second pick to queue')
  }
  const { messageId } = second.value.queued
  await current.settleAccepted(running, 'running')
  await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('codex'))
  await current.settleAccepted(await current.handoffId(first), 'on-codex')
  await eventually(async () =>
    expect(await card(current, messageId)).toMatchObject({ state: 'dispatched' })
  )
  const sent = await current.submission(await current.handoffId(messageId))
  expect(sent).toMatchObject({ targetSelection: { agent: 'codex' }, personPick: true })
})
