import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { createClaudeCliFlagSupport } from '../../../../claude/cli-capabilities/claude-cli-flag-support'
import { createNewerClaudeCheck } from '../../../../claude/cli-capabilities/claude-newer-cli'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { liveInputNotDelivered } from '../../providers/structured-agent-session-dispatch-input'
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

it('returns only the unwritten retry while the next message goes through', async () => {
  const current = await createQueuedMessageTestRig()
  rig = current
  const warm = await current.workingSend()
  await eventually(async () => expect((await current.submission(warm))?.handedOverAt).toBeDefined())
  await current.settleAccepted(warm, 'warm')
  const release = Promise.withResolvers<void>()
  const retry = Promise.withResolvers<void>()
  current.dispatch
    .mockResolvedValueOnce(liveInputNotDelivered())
    .mockImplementationOnce(async () => {
      retry.resolve()
      await release.promise
      return liveInputNotDelivered()
    })
  const { id, result } = current.send('send this once')
  await result
  await eventually(async () => expect(await card(current, id)).toMatchObject({ state: 'returned' }))
  const original = await card(current, id)
  const retryId = hostTestOperationId()
  const press = current.sendNow(id, retryId)
  await retry.promise
  const later = current.send('next', 'queue-if-active')
  await later.result
  release.resolve()
  await press
  await eventually(async () =>
    expect((await current.submission(retryId))?.dispatchState).toBe('rejected')
  )
  expect(await card(current, id)).toMatchObject({
    state: 'returned',
    position: original!.position,
    body: original!.body
  })
  await eventually(async () =>
    expect((await current.handoff(later.id))?.handedOverAt).toBeDefined()
  )
  expect(await current.queuePause()).toBeNull()
  await current.settleAccepted(await current.handoffId(later.id), 'later')
  await current.sendNow(id)
  await eventually(async () => expect((await current.handoff(id))?.handedOverAt).toBeDefined())
  await current.settleAccepted(await current.handoffId(id), 'retry')
  expect(await current.drafts()).toEqual([])
})

async function refusedCard(
  options?: Parameters<typeof createQueuedMessageTestRig>[0]
): Promise<{ current: QueuedMessageTestRig; id: string }> {
  const current = await createQueuedMessageTestRig({
    ...options,
    agent: 'claude',
    restartable: true,
    probeOwner: async () => ({ outcome: 'pid-absent' })
  })
  rig = current
  await current.host.tabs.setSessionTabVisibility(SESSION, true)
  const running = await current.workingSend()
  const { id, result } = current.send('Which color?', 'queue-if-active', {
    carried: { model: 'claude-opus-5-5' }
  })
  expect(await result).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
  const cliTooOld = { model: 'Opus 5.5', agent: 'claude' as const, minVersion: '2.1.280' }
  current.dispatch.mockResolvedValueOnce({
    state: 'rejected',
    ...agentSessionFailureWords(agentSessionFailureFact('modelUnavailable', { cliTooOld }), {
      surface: 'rejection'
    })
  })
  await current.settleAccepted(running, 'running')
  await eventually(async () => expect(await card(current, id)).toMatchObject({ state: 'returned' }))
  return { current, id }
}

it('sends a card its model refused once after the update, however many devices pressed it', async () => {
  const { current, id } = await refusedCard()
  const update = Promise.withResolvers<{ ok: true; version: string }>()
  const press = () => current.host.restartResume.continueAfterClaudeUpdate(SESSION, update.promise)
  const pressed = Promise.all([press(), press()])
  update.resolve({ ok: true, version: '2.1.280' })
  await pressed

  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(3))
  expect(current.dispatch.mock.calls[2]![0]).toMatchObject({
    body: { blocks: [{ text: 'Which color?' }] },
    executionOptions: { model: 'claude-opus-5-5' }
  })
  expect(await card(current, id)).toMatchObject({ state: 'dispatched' })
  expect(await current.sendNow(id)).toMatchObject({ ok: true })
  expect(current.dispatch.mock.calls).toHaveLength(3)
})

it('replaces the refusing Claude when a retry finds an update made outside Orca seconds later', async () => {
  let installed = '2.1.278'
  let now = 0
  const newer = createNewerClaudeCheck({
    resolveCommand: () => ({ command: '/nowhere/claude', prefixArgs: [] }),
    cliFlags: createClaudeCliFlagSupport({
      probe: async () => installed,
      keyOf: async (command) => command,
      budgetMs: 1_000,
      now: () => now
    })
  })
  const chat = () => rig!.host.collaboratorsForTests().sessions.get(SESSION)!
  const newerCliInstalled = () => {
    const generation = String(chat().child!.fence)
    return newer.check({ sessionId: SESSION, generation, version: '2.1.278', cwd: tmpdir() })
  }
  const { current, id } = await refusedCard({
    newerCliInstalled,
    noteCliUpdated: newer.noteUpdated
  })
  const refusing = chat().child!.fence
  expect(await newerCliInstalled()).toBe(false)

  installed = '2.1.280'
  now += 5_000
  const target = await chat().journal.reads.claudeUpdate()
  await current.host.restartResume.continueAfterClaudeUpdate(
    SESSION,
    Promise.resolve({ ok: true, version: installed }),
    target!.submission.clientMessageId
  )
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(3))
  expect(chat().child!.fence).toBeGreaterThan(refusing)
  expect(await card(current, id)).toMatchObject({ state: 'dispatched' })
  newer.dispose()
})

it('keeps that message when Orca quits before the new Claude takes it', async () => {
  const { current, id } = await refusedCard()
  current.holdNextStart()
  await current.host.restartResume.continueAfterClaudeUpdate(
    SESSION,
    Promise.resolve({ ok: true, version: '2.1.280' })
  )
  expect(await card(current, id)).toMatchObject({ state: 'dispatched' })
  await current.crashRestartHostFromDisk()

  await eventually(async () => {
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(page.ok && page.page.queuedMessages).toMatchObject([
      { state: 'waiting', body: { blocks: [{ text: 'Which color?' }] } }
    ])
  })
  expect(current.dispatch.mock.calls).toHaveLength(2)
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

it('retries a refused model after ingress vetoes eviction without holding other sends', async () => {
  const { current } = await refusedCard()
  const { runtimeState, sessions } = current.host.collaboratorsForTests()
  const sink = runtimeState.currentEventSink(SESSION)!
  const old = sessions.get(SESSION)!.child!
  const ingress = Promise.withResolvers<{ ok: true }>()
  const reached = Promise.withResolvers<'waiting' | 'dispatched'>()
  const state = sink.state
  let pending = true
  vi.spyOn(sink, 'state').mockImplementation(() => ({
    ...state(),
    queuedWorkOperations: pending ? 1 : 0
  }))
  vi.spyOn(sink, 'landed').mockImplementation(() => {
    reached.resolve('waiting')
    return ingress.promise
  })
  const dispatched = Promise.withResolvers<number>()
  current.dispatch.mockImplementationOnce(async () => {
    reached.resolve('dispatched')
    dispatched.resolve(sessions.get(SESSION)!.child!.fence)
    return { state: 'admitted' }
  })
  try {
    await current.host.restartResume.continueAfterClaudeUpdate(
      SESSION,
      Promise.resolve({ ok: true, version: '2.1.280' })
    )
    expect(await reached.promise).toBe('waiting')
    expect((await current.send('Another question', 'queue-if-active').result).ok).toBe(true)
    expect(current.dispatch.mock.calls).toHaveLength(2)
  } finally {
    pending = false
    ingress.resolve({ ok: true })
  }
  expect(await dispatched.promise).toBeGreaterThan(old.fence)
})
