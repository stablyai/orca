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
import * as relays from '../../../../provider-relay/app-provider-relays'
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
  const cliTooOld = {
    model: 'Opus 5.5',
    agent: 'claude' as const,
    minVersion: '2.1.280',
    cliVersion: '2.1.278'
  }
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

it.each(
  ['attached', 'not attached yet'].flatMap((kept) => [
    { kept, installed: '2.1.278', holds: false },
    { kept, installed: null, holds: false },
    { kept, installed: '2.1.280', holds: true }
  ])
)('reopened with a kept Claude $kept, $installed installed: holds=$holds', async (row) => {
  const probe = vi.fn(async () => row.installed)
  const newer = createNewerClaudeCheck({
    resolveCommand: () => ({ command: '/nowhere/claude', prefixArgs: [] }),
    cliFlags: createClaudeCliFlagSupport({
      probe,
      keyOf: async (command) => command,
      budgetMs: 1_000,
      now: () => 0
    })
  })
  const chat = () => rig!.host.collaboratorsForTests().sessions.get(SESSION)!
  const { current } = await refusedCard({
    hostDeps: { createWorkspacePathResolver: () => async () => tmpdir() },
    // A reattached Claude names its version only with its next turn.
    newerCliInstalled: async (_chat, saved) => {
      const generation = chat().child?.generation ?? undefined
      const cwd = generation ? tmpdir() : saved?.cwd
      const version = saved?.version ?? null
      return cwd ? newer.check({ sessionId: SESSION, generation, version, cwd }) : 'unknown'
    }
  })
  const launchFence = current.store.getRecord(SESSION)!.lease.runtimeFence
  await current.crashRestartHostFromDisk()
  await current.host.history({ sessionId: SESSION, direction: 'tail' })
  const getRecord = current.store.getRecord.bind(current.store)
  vi.spyOn(current.store, 'getRecord').mockImplementation((id) => {
    const agent = { hostId: 'local', pid: 2, processStartTimeMs: 1, spawnToken: 'kept' }
    const daemon = { instance: 'daemon', pid: 1, startedAtMs: 1 }
    const fence = chat().child?.fence ?? launchFence
    const run = { kind: 'relayed', fence, launchFence, relayId: 'kept', daemon, agent } as const
    return { ...getRecord(id)!, lastRunPlacement: run }
  })
  if (row.kept === 'attached') {
    await current.settleAccepted(await current.workingSend(), 'attached')
    const handle = { idKind: 'task_id', id: 'command' } as const
    const child = { handle, kind: 'command', residency: 'background', state: 'working' } as const
    current.host.publishChildWorkEvidence(SESSION, [
      { type: 'live', observedAt: 1, child: { ...child, stoppable: true } }
    ])
  }
  using _kept = vi.spyOn(relays, 'providerRelayRunLiveness').mockResolvedValue('kept')
  const { id, result } = current.send('Once more', 'queue-if-active', {
    carried: { model: 'claude-opus-5-5' }
  })
  expect(await result).toMatchObject({
    ok: true,
    value: row.holds ? { queued: { messageId: id } } : { submission: { clientMessageId: id } }
  })
  newer.dispose()
})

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
